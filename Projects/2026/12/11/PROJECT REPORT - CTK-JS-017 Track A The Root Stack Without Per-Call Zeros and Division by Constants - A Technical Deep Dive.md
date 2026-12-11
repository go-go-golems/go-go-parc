---
title: "The root stack without per-call zeros, and division by constants: CTK-JS-017 Track A"
date: 2026-12-11
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-017a
branch: ctk-js-017/track-a
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/64
tickets: [CTK-JS-017]
tags: [compiler-toolkit, mid, garbage-collection, root-stack, strength-reduction, x86-64, aarch64, project-report]
status: open
---

# The root stack without per-call zeros, and division by constants

Track A of CTK-JS-017 changes shared compiler code in two places. The first is mid's precise root pass, which keeps
the tagged values of compiled JavaScript visible to a moving collector: it now stores fewer words before each call
that may collect. The second is mid's simplifier, which now turns a division by a constant into a multiplication by a
precomputed "magic number", with two new mid ops for the high half of a 64-bit product so that 64-bit divisions can be
reduced too. The track also found that its own first design for the root stack made programs slower, measured why, and
replaced it before the pull request. That episode is the most instructive part of this report and gets its own section.

This report continues the CTK-JS-015/016/017 line.
[[PROJECT REPORT - compiler-toolkit - ctk-js Unboxed Doubles and String Fast Paths - Boxes Owned by Their Fields, Elements That Hold float64, Built-ins Called Behind a Compare, and No Division in Number to String - A Technical Deep Dive|CTK-JS-015]]
wrote the runtime's number formatting with a hand-made division by 10 (`Div10` on a four-product `UMulHigh64`), which
this track replaces with the general rule.
[[PROJECT REPORT - CTK-JS-016 Real Programs and a Native Compile Linear in Function Size - A Technical Deep Dive|CTK-JS-016]]
left React's native compile with an allocation pass whose time grows faster than linearly in function size and named
the inline caches' cold miss paths as the cause; the root pass's stores on those paths are what Track A removes.
Track B of the same ticket is
[[PROJECT REPORT - CTK-JS-017 Track B Branches on Combined Conditions - A Technical Deep Dive|branches on combined conditions]].

> [!summary]
> - **Run time (uu, before → after, run time ratio, geometric mean of 21 JS kernels):** ours 0.993, ours-pgo
>   (profiled) 0.965, ours-wasm 0.994. numstr's profiled build 1 059 → 919 ms (division by 10 and 100 is a multiply),
>   closures 178 → 133, splay 1 060 → 892. C benchmarks unchanged within noise on uu and bling.
> - **Compile time and size (React's whole-program rung, inline caches on):** mid values 534 750 → 460 001 (−14 %),
>   machine values 463 406 → 397 876, `.so` 3.89 → 3.01 MB (−23 %); without inline caches the `.so` falls 2.02 → 1.34
>   MB. compileMid 26.1 s on a quiet uu and 49.5 s on a loaded one before; 26.7 s after on a loaded one.
> - **A design corrected by measurement:** removing every zero store (the first D1) let root-stack words keep dead
>   objects alive. acorn-parse's profiled build copied 5.18 M objects instead of 2.56 M and ran 2 006 → 2 304 ms. Zeroing
>   each frame's words once at entry restores 2.56 M copies and keeps the compile-time gain.
> - **Gates:** a narrowed checkpoint, r3812, passed (1 277 items: the reached suites on x86-64, two AArch64 items, Lua and SQLite natively); GitHub Actions `test` and `gb-firmware` passed.

## 1. Vocabulary

- **mid** is the toolkit's SSA IR (`packages/mid`). Every front end lowers to it (C, Wasm, JavaScript); every backend
  selects machine code from it (x86-64, AArch64, RV32) or emits Wasm from it.
- **A root** is a value that holds a tagged JavaScript value, a pointer into the heap or a small integer. apps/js's
  collector (`apps/js/runtime/gc.rtq`) is a Cheney copying collector: every collection moves every live object, so every
  root a suspended function holds must be found and rewritten.
- **The root stack** is a region of linear memory (1 MiB for a whole program) where functions put their roots while
  they call something that may collect. Global `root_sp` is its top. A function whose largest call keeps n roots
  *reserves* n 8-byte words in its entry (`base = root_sp; root_sp = base + 8n`) and gives them back on every exit.
  The collector scans every word from the root stack's base to `root_sp`, so each of those words must be zero or a
  valid tagged value at every collection.
- **A collecting call** may reach the collector. mid's root pass (`packages/mid/src/opt/gcroots.ts`, precise mode)
  finds them transitively from the collector's name.
- **A save** is the volatile store of a root into its word before a collecting call; **a reload** is the volatile load
  after it, because the object may have moved. An **SSA repair** (mid's `SsaBuilder` as an updater) makes every later
  use read the reload and creates **block parameters** where a path with a reload meets a path without one.
- **An inline cache (IC) miss path** is the cold path of a property access or call site: it calls a runtime handler
  that may allocate, so it is a collecting call on a cold path that rejoins the fast path.
- **A magic number** m and shift p turn ⌊x / d⌋ into ⌊x·m / 2^p⌋ for every x of the width.
- **A high multiply** is the upper half of a double-width product: `i64.mulh_u(x, y)` = ⌊x·y / 2^64⌋, operands read as
  unsigned; `i64.mulh_s` the same, read as signed.

## 2. The root stack

### 2.1 What the pass did before

Before a collecting call that keeps k roots, the precise pass stored the k roots into words 0…k−1 of the function's
reservation and stored zeros into words k…n−1. After the call it reloaded the k roots. The zeros guaranteed the
collector's invariant: whatever an earlier call of this frame, or an earlier frame at the same depth, had left in words
k…n−1 was overwritten before the collector could see it.

`scripts/01-miss-path-anatomy.ts` counted what this costs in React's program after `compileWhole` (laptop, counts only):

| React, all functions, caches on | count |
|---|---:|
| mid values | 534 750 |
| cold values | 131 083 |
| root saves | 49 208 |
| zero stores | 47 591 |
| root reloads | 49 254 |
| collecting calls (miss handlers among them) | 15 098 (3 722) |

Every IC site's miss path is a collecting call on a cold path. A function with many sites has a large n, and each
site's call kept few roots, so most of its stores were zeros: pushStartInstance alone had 14 191 zero stores against
8 409 saves.

### 2.2 The first design: no zeros, the collector clears

The design (D1) removed the zero stores and asked the collector to keep the invariant instead: after every collection
it would fill the root stack above the top with zeros, so that a new frame always reserves zero or valid words. A fill
to the end of a 1 MiB root stack at each of semver-many's 6 067 collections would write 6 GB, so the build made the
global `root_limit` a high-water mark: every word at or above it is zero; a reservation past it calls the overflow
function with the new top, which raises the limit by 8 KiB and returns; a collection fills `[root_sp, root_limit)` and
lowers the limit to the top. The heap verifier checked the words above the top.

That version was built (commit 9b1f79f), tested (a mock collector in `gcroots-precise.test.ts` counting "stale" words,
apps/js's verifier, the GC stress tests), and timed.

### 2.3 What the measurement showed

React's compile counts fell as expected: 534 750 → 477 732 mid values with this alone. The timed real programs did not
follow. On uu (one timing CPU per run; the before and after on different timing CPUs), the profiled builds of two
allocating programs ran slower, and an A/B pair of small requests confirmed it was not the CPU:

| ours-pgo, uu, 5 rounds | before (3b0b671) | first D1 + A2 + A3/A4 |
|---|---:|---:|
| acorn-parse | 2 006 ms | 2 304 ms (1.149) |
| semver-many | 9 956 ms | 11 148 ms (1.120) |
| node, for reference | 400 / 641 ms | 414 / 639 ms |

The laptop has no performance counters for unprivileged users (`perf_event_paranoid` is 4), and uu is reserved for
gated timing, but valgrind was available. Instruction counts are deterministic, so `valgrind --tool=callgrind` on both
builds of acorn-parse's profiled program answered the question directly:

| acorn-parse ours-pgo | before | first D1 |
|---|---:|---:|
| instructions executed | 19 417 000 917 | 20 273 185 999 |
| the collector's forward/copy function (f160): calls | 20 347 430 | 37 143 444 |
| `memory.copy` calls (objects copied) | 2 560 284 | 5 176 630 |
| collections | 68 | 67 |
| `memory.grow` calls | 4 | 6 |

The program's own code ran slightly fewer instructions (its largest function 5.24 G → 5.16 G). The collector copied
twice as many objects over the same number of collections, and the heap grew two more times. The objects were kept
alive by root-stack words.

The mechanism follows from what the zeros used to do. They did two jobs, and the collector's fill did only one. The fill
keeps every word *valid*: no word points into the space the last collection left. It does not keep words *current*.
Between two collections, a recursive-descent parser such as acorn creates and returns from thousands of frames at the
same depths. Each new frame reserves words that a sibling frame wrote since the last collection, with pointers to
that sibling's tokens, nodes and temporary arrays. Those values are valid, so the collector treats them as roots and
copies everything they reach. Before, the new frame's first collecting call overwrote them with zeros or its own roots.
The design document had said a stale word "keeps an object alive until the frame overwrites the word or returns …
JavaScript cannot observe this". The semantics claim was right; the cost claim was not.

### 2.4 The design as built: zero once, at entry

The fix keeps both jobs and costs less than either earlier version on the paths that matter. Each reservation stores
zero into its n words once, in the function's entry, right after `root_sp` moves (no call can come between). A
collecting call then stores only the roots it keeps. The invariant needs nothing from the collector:

- every word below `root_sp` was zeroed by the frame that reserved it, and afterwards holds only that frame's roots, which
  the collector updates;
- words at or above `root_sp` are never read;
- a word a call does not use keeps an earlier root of the *same* frame, until the frame stores another root there or
  returns. The retention is bounded by one frame's own roots.

```ts
// packages/mid/src/opt/gcroots.ts, reserve(): after the overflow check
const z = fn.builder(body.values()[0] as V) as unknown as Record<string, any>;
z['global.set'](top, { global: rs.sp });
// the words once, before any call: no frame sees what an earlier one left (the header's contract)
const zero = z['i64.const'](0n);
for (let i = 0; i < words; i++) z['i64.store'](base, zero, { offset: 8 * i, align: 3, volatile: true });
```

A frame pays n stores per invocation instead of n − k per collecting call. In React the constant stores to the root
stack fall from 47 591 to 1 144. The high-water mark, the returning overflow function, the collector's fill and the
verifier's extra rule were all removed; apps/js's runtime is byte-for-byte main's again. Under callgrind the final build
of acorn-parse copies 2 560 282 objects, grows the heap 4 times, and executes 19 360 288 420 instructions (before:
19 417 000 917).

```mermaid
flowchart LR
  A[reserve n words<br/>root_sp += 8n] --> Z[store 0 into<br/>words 0..n-1]
  Z --> S1[save roots of call 1<br/>into their home words]
  S1 --> C1[collecting call 1]
  C1 --> R1[reload]
  R1 --> S2[save only what the<br/>home words do not hold]
  S2 --> C2[collecting call 2]
  C2 --> X[root_sp = base<br/>on every exit]
  style Z fill:#e8f4e8
  style S2 fill:#fff4d6
```

A test in apps/js failed on the first D1 as well, which the timing did not single out: `stages.test.ts`, "an inlined
builtin's copy is charged to the call's instruction", found `LoadGlobal` no longer inlined at the top level of a corpus
program. That version's overflow function returned, so each reservation's cold block jumped back into the function's
body, which became a merge point with a call on one of its paths. With the final design (the overflow does not return,
the entry zeroes) the test passes; which of the two changes restored the inlining was not isolated.

### 2.5 One home word per root, and saves that are not needed (D2)

Q1 of the design said to build D2 only if React's allocation slope (the exponent of compile time against function size
in the register allocator) stayed above 1.3 after D1. It was 1.53, so D2 was built (commit d70563d).

Before D2 the word of a root depended on the call: word k held the call's k-th root. A root kept across two calls could
sit in word 0 for one and word 2 for the other, so it had to be stored twice. D2 gives each root a *home word* for the
whole function, by a greedy colouring: roots in order of first use, each taking the lowest word not taken by a root
kept by any of the same calls.

```ts
function homeWords(plans: [V, V[]][]): Map<V, number> {
  const callsOf = new Map<V, V[][]>();
  for (const [, keep] of plans) for (const x of keep) (callsOf.get(x) ?? (callsOf.set(x, []), callsOf.get(x)!)).push(keep);
  const home = new Map<V, number>();
  for (const [x, keeps] of callsOf) {
    const taken = new Set<number>();
    for (const keep of keeps) for (const y of keep) if (home.has(y)) taken.add(home.get(y)!);
    let w = 0;
    while (taken.has(w)) w++;
    home.set(x, w);
  }
  return home;
}
```

With fixed homes, a save is redundant when its word already holds the value on every path to it. After the SSA repair
the pass runs a forward must-dataflow over the blocks. The state maps a word to the value it is known to hold:

- a save sets its word to the stored value (looking through `ptr.toint`);
- a reload sets its word to the reload itself (the word holds what was just loaded);
- a collecting call forgets every word (the collector may rewrite them; the reloads that follow set the kept ones);
- at a block with several predecessors, a word keeps a value all incoming states agree on, or else the block parameter
  whose argument on each edge is what that edge's word holds. This second rule is what lets a save after a diamond go:
  the repair made a parameter merging x and its reload, and the word holds exactly that parameter.

A save whose word already holds its value is erased; then `removeDeadParams` and the reloads nobody reads go (they are
volatile, so no later pass would remove them). The test `CHAIN` keeps one root across three calls in a row and a diamond
whose one arm collects: 5 calls, 1 store, 1 reload.

The first version of this dataflow did not terminate on real code. `gc.test.ts` and four stress files ran into a 28-minute
timeout with no output; a counter in the fixpoint loop then reported:

```
Error: DBG no fixpoint in NormalizeProperties: 33 blocks, block InObjectOffset_return27: in  old out 0=i64.load 1=i64.load 2=i64.load
```

The block-parameter rule is not monotone: a word can hold value v while only one predecessor is known, the parameter
when both are, and v again after a later change upstream, so a loop's states can cycle. The fix narrows each block's
out state: a recomputed out keeps only the words the previous out agrees on. Every out can only lose words, so the
iteration ends. It stays sound because, when it ends, each block's out is a subset of what its transfer function gives
from its predecessors' final outs; any change to a predecessor requeues the block. In React, D2 takes the saves from
49 208 to 36 440 and the reloads from 49 254 to 43 034.

## 3. High multiplies in mid (D8)

A 64-bit division by a constant needs the upper 64 bits of a 128-bit product. mid had `i64.mul` (the lower half) and
nothing else, which is why CTK-JS-015 wrote `UMulHigh64` in rtq out of four 32 × 32 products. Track A adds two ops:

```ts
// packages/mid/src/ir.ts
.op('i64.mulh_u', { args: 2, type: 'i64', eval: ([x, y]) => BigInt.asIntN(64, (BigInt.asUintN(64, x) * BigInt.asUintN(64, y)) >> 64n) })
.op('i64.mulh_s', { args: 2, type: 'i64', eval: ([x, y]) => BigInt.asIntN(64, (BigInt(x) * BigInt(y)) >> 64n) })
```

They are *mid-only* ops, like the overflow predicates: a target that has them keeps them, every other target gets them
expanded by `legalizeMid`. The expansion is the schoolbook product of 32-bit halves with the carries of the middle
terms; the signed form subtracts the correction terms for negative operands. `legalizeMidWith({ mulh: 'keep' })` is
what the native pipeline (`packages/backend/src/compile.ts`) asks for.

| target | `i64.mulh_u` | `i64.mulh_s` |
|---|---|---|
| x86-64 | `mul r` (rax × r → rdx:rax), result rdx | `imul r` |
| AArch64 | `umulh xd, xn, xm` | `smulh xd, xn, xm` |
| Wasm | the expansion | the expansion |
| RV32 | the expansion, then RV32's i64 legalization: `mul` + `mulhu` per product | same |

x86-64's one-operand multiply has fixed registers: one operand in rax, the result in rdx, rax clobbered. The selector
models it as a machine op `mulh` (`packages/backend/src/x64/ir.ts`: `clobbers: ['rax']`, `early: true`), its first
operand fixed to rax and its result to rdx, then copied out; the emitter checks the registers and prints `mul` or
`imul` with the second operand.

## 4. Division by constants (D9)

### 4.1 The rule

A hardware division is slow: tens of cycles for 64-bit `idiv` on x86-64, against three or four for a multiply. A
compiler that knows the divisor replaces the division with a multiply-high and shifts (T. Granlund and P. Montgomery,
"Division by Invariant Integers using Multiplication", PLDI 1994; H. Warren, *Hacker's Delight*, ch. 10). For an
unsigned w-bit x and a divisor d that is not a power of two:

- choose the smallest p ≥ w for which m = ⌈2^p / d⌉ satisfies m·d − 2^p ≤ 2^(p−w);
- then ⌊x / d⌋ = ⌊x·m / 2^p⌋ for every x < 2^w.

For d = 10 and w = 32: p = 35, m = ⌈2^35/10⌉ = 3 435 973 837 = 0xCCCCCCCD, and m·10 − 2^35 = 2 ≤ 2^3. m can need w + 1
bits (d = 7 at 64 bits: m = 2^64 + 0x2492492492492493, p = 67); then the code multiplies by m − 2^w and adds x back
without overflowing, as t + ((x − t) >> 1). The signed rule uses m = ⌊2^p/d⌋ + 1 with the bound 2^(p−w+1) and adds 1
for a negative x (subtracting x >> (w−1)), so the quotient rounds toward zero. A remainder is x − q·d. A division marked
`exact` (the dividend is known to be a multiple) is a shift and a multiply by the divisor's odd part's inverse modulo
2^w, found by Newton's iteration.

The rule lives in `packages/mid/src/opt/divide.ts`; mid's `simplify` calls it for `div_u`, `div_s`, `rem_u`, `rem_s` by a
constant after its own power-of-two rules. It returns null for 0 (traps), ±1 (an identity, or for `div_s` by −1 a trap
at MIN that must stay), signed MIN, and the powers of two that simplify handles. A 32-bit division uses a 64-bit
product of the zero- or sign-extended operand, which is exact; a 64-bit one uses the new high multiplies.

### 4.2 What the backends emit

`scripts/07-division-asm.ts` compiles four Wasm functions through mid's simplify and both native backends
(`sources/07-division-asm.txt`). `u32 x / 10`:

```asm
; x86-64                          ; AArch64
mov eax, 3435973837               movz x1, #0xcccd, lsl #0
imul rdi, rax                     movk x1, #0xcccc, lsl #16
shr rdi, 35                       mul x0, x0, x1
mov eax, edi                      lsr x0, x0, #35
ret                               mov w0, w0
```

`u64 x / 7`, the 65-bit magic number with the add fix-up:

```asm
; x86-64                          ; AArch64
movabs rcx, 2635249153387078803   movz/movk x1 = 0x2492492492492493
mov rax, rdi                      umulh x1, x0, x1
mul rcx            ; rdx = high   sub x0, x0, x1
sub rdi, rdx                      add x0, x1, x0, lsr #1
shr rdi, 1                        lsr x0, x0, #2
lea rax, [rdi + rdx]
shr rax, 2
```

`s64 x % 10` on AArch64 ends in `msub x0, x2, x1, x0`: the remainder's x − q·d in one instruction.

### 4.3 The runtime's hand-made divisions

CTK-JS-015 had written number formatting with `Div10(e)` (a `UMulHigh64` of four products) because mid could not
divide by a constant cheaply. With the rule, `conversions.rtq` says `e / 10` sixteen times; `UMulHigh64` became an
extern `MulHigh64` bound to `i64.mulh_u`; `WriteUint32Digits` divides a `uint32` by 100 and 10 (a 32-bit rule is one
64-bit multiply, while dividing the `uint64` would cost the four-product expansion on Wasm). After mid's optimizer,
`scripts/04-branch-and-division-counts.ts corpus/numbers.js` finds no division by a non-power-of-two constant left.

### 4.4 Tests

The division rule is tested where it can fail. `packages/mid/test/divide.test.ts` checks the magic numbers against
Hacker's Delight's table, the inverse, the two ops and their expansion on 51 × 51 operand pairs, and every op at both
widths for about 150 divisors (3 to 40, every 37th to 1 000, 2^k ± 1, 10^k, calendar constants, negatives, the
extremes) times about 50 operands, on mid's interpreter before and after legalization: more than 10 000 results
against BigInt. `apps/wasm/test/divide.test.ts` runs 864 calls on four engines: natively (the machine's own backend),
as Wasm on node (the expansion), on the RV32 emulator (the expansion, `mulhu` present), and checks that x86-64 and
AArch64 select `mul`/`imul` and `umulh`/`smulh`. The emulator run is the only place RV32's high-multiply lowering is
exercised in this track; no full RV32 run was made (native only, the user's rule).

## 5. Failures on the way

- **Node's heap in the benchmark build.** The first "before" runs failed in `bench.ts build`: "FATAL ERROR: Ineffective
  mark-compacts near heap limit … JavaScript heap out of memory" (4 GB) after building acorn-parse. One build process
  builds every workload and its memory grows with each. The track's timing requests ran the build with a 12 GB heap
  through a ticket gate script (`gate-track-a/94-timing-heap.ts`); the underlying growth is a finding, not fixed here.
- **`text.push(...body)`.** The x86-64 and AArch64 module emitters spread a function's assembly lines as arguments;
  semver-many's largest function overflowed the stack ("RangeError: Maximum call stack size exceeded" at
  `x64/module.ts:249`, `a64/module.ts:104`). Fixed in 1528cad by pushing lines one by one. The "before" of the real
  programs is 3b0b671 plus this fix.
- **The dataflow cycle** (§2.5) and **the first D1's retention** (§2.3).
- **A divide test's own bugs:** `null` as an interpreter context ("Cannot read properties of null (reading 'fuel')"),
  duplicate function names after normalizing divisors, an exact-division test that made non-multiples for an unsigned
  divisor above half the range. A self-review of `divide.ts` before any test ran caught d = 0 looping forever in
  `magicSigned` and `div_s` by −1 losing its trap at MIN.
- **Machine conditions.** bling.local stopped resolving over mDNS for the whole second day; the scripts reached it by
  address with its known host key. A zsh loop passed each timing run's options as a single word ("unknown option
  --rounds 3 --builds …"), and a `pkill -f` in the same command killed its own shell.

## 6. Measurements

All timed runs are gated `timing` requests on uu (AMD Ryzen 9 3950X; one of two reserved timing CPUs, CPU 15 or CPU
11, each with its L3 group idle) or bling's detached script (an AArch64 GB10, one Cortex-X925). uu ran three tracks'
work that day, so the "before" and "after" runs often landed on different timing CPUs at different loads; the tables
say which. The before is 3b0b671 (main plus the ticket); the after is 4b15a13.

### 6.1 Compile time and code size

`bench.ts compile-time --rungs react --ics both --workloads programs`, rung/react:

| caches on | before (CPU 11, load 4) | before, again (CPU 15, load 8–14) | after (CPU 15, load ~9.6) |
|---|---:|---:|---:|
| mid values (whole → optimized) | 534 750 → 487 173 | same | 460 001 → 415 425 |
| machine values | 463 406 | same | 397 876 |
| compileMid ms | 26 072 | 49 527 | 26 672 |
| … allocate ms | 18 674 | 34 279 | 15 574 |
| … select ms | 4 130 | 8 660 | 7 907 |
| allocate slope (functions ≥ 1 000 values) | 1.47 | 1.49 | 1.55 |
| `.so` bytes | 3 886 168 | same | 3 005 528 |

The same compiler on the same input took 26 s in one run and 49.5 s in another: on a loaded uu the milliseconds of a
compile vary by nearly a factor of two, so the counts are the column to trust. Against the run at comparable load,
compileMid falls 46 % and allocation 55 %; against the quiet run, compileMid is 2 % higher and allocation 17 % lower. The
slope over the large functions rose from 1.47 to 1.55 while their total time fell; why was not examined.

Without inline caches the effect is larger, because the zero stores were in every function with a reservation, not
only on miss paths: values 315 587 → 223 578 (−29 %), `.so` 2.02 → 1.34 MB, compileMid 8.3 / 14.1 s → 6.9 s. The other
programs' `.so` with caches on: crypto 3.52 → 2.43 MB, acorn-parse 4.44 → 3.96, react-ssr 3.98 → 3.08, semver-many
2.40 → 1.98.

### 6.2 Run time: JS kernels

`tools/bench-js`, 21 kernels, 3 rounds, run time (startup subtracted), after/before:

| | node | ours | ours-pgo | ours-wasm |
|---|---:|---:|---:|---:|
| uu geomean (before CPU 15, after CPU 11) | 0.998 | 0.993 | 0.965 | 0.994 |
| uu ratio to node, before → after | 1 | 2.875 → 2.862 | 2.065 → 1.997 | 3.326 → 3.312 |
| bling geomean | 1.004 | 1.030 | 0.985 | 0.968 |
| bling ratio to node, before → after | 1 | 2.353 → 2.415 | 1.719 → 1.687 | 3.703 → 3.571 |

| uu, ms before → after | ours | ours-pgo | ours-wasm |
|---|---:|---:|---:|
| numstr | 1 240 → 1 133 | 1 059 → 919 | 1 323 → 1 405 |
| closures | 246 → 225 | 178 → 133 | 390 → 363 |
| splay | 1 047 → 928 | 1 060 → 892 | 1 126 → 1 089 |
| strsearch | 518 → 490 | 608 → 504 | 346 → 333 |
| props | 7 316 → 7 944 | 7 672 → 7 591 | 9 409 → 8 332 |
| fib | 172 → 192 | 173 → 176 | 286 → 286 |
| strbuild | 575 → 621 | 433 → 426 | 696 → 710 |

numstr is the division rule: the runtime's number formatting divides by 10 and 100 with a multiply in both native
builds (on bling 0.895 and 0.865). Its Wasm build gets slower (1.062 on uu, 1.030 on bling). On Wasm the 64-bit
divisions by 10 are the four-product expansion of `i64.mulh_u`, the same arithmetic rtq's `UMulHigh64` wrote by hand
before, so the cause is elsewhere and was not found. splay allocates, and its gain is the root stack's fewer
stores. fib, strbuild and props rise in one build each while the other builds of the same change fall or stay; fib's
loop has no root-stack traffic. These three are not explained. On bling, `ours` rises in the geometric mean because of
kernels whose run time is a few milliseconds after the startup is subtracted (series 2.86 → 4.12 ms, mandel 6.79 → 7.82
ms); the long kernels move within ±2 %.

### 6.3 Run time: real programs

The real programs are timed once at integration, on the combined branch (the coordinator, 2026-12-11: "kill the timing
parts that are not needed"). What was measured in this track: the profiled builds of the two programs that regressed
with the first D1, an A/B pair at 5 rounds each:

| ours-pgo, uu | before | first D1 | final |
|---|---:|---:|---:|
| acorn-parse | 2 006 ms | 2 304 | 2 195 |
| semver-many | 9 956 | 11 148 | 9 986 |
| node acorn-parse / semver-many | 400 / 641 | 414 / 639 | 424 / 643 |

semver-many is back to its before. acorn-parse is 9.4 % above its before in milliseconds and 3.4 % above it relative to
node in the same run; under callgrind the final build executes fewer instructions than the before (19.36 G against
19.42 G) and copies the same objects. The before ran on CPU 15, the final on CPU 11.

### 6.4 Run time: C

`tools/bench`, kernels and programs, 3 rounds; `ctkc` is ctk-c through mid and our backend, the build whose divisions
go through mid's simplify (clang's Wasm, `ours`, arrives with clang's own strength reduction):

| geomean after/before | clang | ours | ctkc |
|---|---:|---:|---:|
| uu (before CPU 15, after CPU 11) | 1.002 | 1.003 | 1.008 |
| bling (no `ours` for the programs: no Wasm clang there) | 0.996 | 1.001 | 0.995 |

Unchanged within the noise between runs (clang's own chibicc moved 0.936 on uu). Where ctk-c's programs divide by
constants in hot code was not investigated.

## 7. Gates

The pull request's verdict is a narrowed checkpoint, not `pr`: the brief asked for the suites the change reaches, on
x86-64, with a few real-world C programs, and native engines only. `npm run gate -- plan checkpoint --base origin/main`
listed the reached suites (apps/js, apps/wasm, packages/backend and packages/mid changed); a ticket gate script
(`gate-track-a/95-x64-mostly.ts`) kept their x86-64 column, plus two AArch64 items for this change's own AArch64 code:
`test/apps/wasm`, whose `divide.test.ts` runs the division rule natively, and `bench`.

| suite | r3812 (with r3747's items) |
|---|---|
| test/packages/mid, test/packages/backend | 84 + 84, 15 + 15 (checks off and on) |
| test/apps/c; test/apps/wasm x64, arm64; test/apps/js | 223 + 223; 284 + 284, 286 + 286; 523 + 626 |
| ladder/js | interp, mid, wasm, native: 7 each |
| spec/native | v1 18 830, v2 52 811, eh 205 |
| bench x64 and arm64, bench-js, bench-js-programs | every build's outputs against the reference |
| stress/js-gc | 122 programs with a collection at every allocation |
| realworld/lua, realworld/sqlite (native) | 8 + 35, 4 + 5 |

The first full checkpoint (r3669, on the first D1) was cancelled at 1 125 of 1 225 items when the tree changed; it had
one failure, the inlining test of §2.4. The first checkpoint of the final tree (r3747) passed but had matched no
real-world suite: `--suites` takes the suite's name (`realworld/lua`), and `realworld/lua engine=native`, as the plan
prints it, matched nothing. r3812 added the two and reused the 1 225 proven items.

## 8. Compatibility breaks

- mid's precise root pass zeroes a reservation in the function's entry instead of before each collecting call, and a
  root's word is its home word for the whole function, not its position in the call's keep list. `GcRootsStats` gains
  `zeros`. The `rootStack` option is unchanged.
- mid gains `i64.mulh_u` and `i64.mulh_s` (mid-only; `LegalizeMidOptions.mulh`).
- rtq loses `Div10` and `UMulHigh64`; `MulHigh64` is an extern.
- Generated code changes for every program with a division by a constant or a precise root stack.

## 9. What is open

- **Q4, removing `HOT_CALL`,** waits for Track C's changes to calls.
- **The unexplained movements:** fib, strbuild, props `ours` on uu; acorn-parse's profiled build's remaining 3.4 %
  relative to node.
- **numstr's Wasm build** is 3–6 % slower; the arithmetic of its divisions is the same as before.
- **The bench build's memory:** one `bench.ts build` process for every workload needs more than node's default heap.

## 10. Where to look

- `packages/mid/src/opt/gcroots.ts`: the header (the precise mode's contract), `reserve`, `homeWords`,
  `dropRedundantSaves`.
- `packages/mid/src/opt/divide.ts`: the magic numbers and the forms; `simplify.ts` calls it.
- `packages/mid/src/legalize.ts` (`expandMulh`), `packages/backend/src/x64/{ir,select,emit}.ts`,
  `packages/backend/src/a64/select.ts`.
- Tests: `packages/mid/test/gcroots-precise.test.ts`, `packages/mid/test/divide.test.ts`,
  `apps/wasm/test/divide.test.ts`.
- The ticket: `ttmp/2026/12/10/CTK-JS-017--…/design-doc/01-…md` §2.2 (D1 and "D1 as built"), §5;
  `log/02-track-a-build-diary.md`; `sources/` (timing, compile time, anatomy counts, the division assembly).
