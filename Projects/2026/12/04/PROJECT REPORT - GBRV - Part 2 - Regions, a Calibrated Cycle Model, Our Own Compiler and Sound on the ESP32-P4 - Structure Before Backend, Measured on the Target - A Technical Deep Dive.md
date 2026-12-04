---
title: "GBRV, part 2: regions, a calibrated cycle model, our own compiler and sound on the ESP32-P4 — structure before backend, measured on the target"
aliases:
  - GBRV, report 2
  - GBRV-002 to GBRV-005
  - Our own Game Boy compiler on the ESP32-P4
tags: [project, gameboy, riscv, esp32-p4, recompilation, compilers, cost-model, embedded]
type: project
status: active
created: 2026-12-04
repo: /home/manuel/code/wesen/2026-12-04--gb-riscv32
tickets: [GBRV-002, GBRV-003, GBRV-004, GBRV-005]
previous_report: "[[PROJECT REPORT - GBRV - Three Game Boy Games Recompiled to RV32 on the PicoCalc ESP32-P4 - One Instruction Table, an Event Horizon and Bit-Identical Frames - A Technical Deep Dive]]"
code_revisions: [cb66424, 5b58576, 7384567, 1678dbc, 6056d5e, c656346, 25de25a, c762622, 3a953d6, 5760757, 751be06, a396d38, 24a154d]
head_revision: dee0f4f
board: PicoCalc with an ESP32-P4 (rev v1.3), ESP-IDF v5.4.2
---

# GBRV, part 2: regions, a calibrated cycle model, our own compiler and sound

This is the second report on GBRV, the project that compiles the code of three Game Boy games (*Super Mario Land*, *Metroid II: Return of Samus*, *Super Mario Land 2: 6 Golden Coins*) to RV32 machine code and runs it on the ESP32-P4 of a PicoCalc handheld. The first report, [[PROJECT REPORT - GBRV - Three Game Boy Games Recompiled to RV32 on the PicoCalc ESP32-P4 - One Instruction Table, an Event Horizon and Bit-Identical Frames - A Technical Deep Dive|GBRV, part 1]], covered ticket GBRV-001: the recompiler from SM83 to C, the runtime with its lazy devices and event horizon, hybrid code discovery and the first board results, followed by a dated correction. This report covers everything since, tickets GBRV-002 to GBRV-005, from region compilation (`cb66424`) to a compiler that runs on the P4 itself (`24a154d`, diary `dee0f4f`).

The work of this part asked one question several times in different forms: where does the time go on this chip, and which change removes it? The answers were often not the ones a count of instructions predicted. Section 1 restates the system as part 1 left it and defines the vocabulary. Section 2 is region compilation and the device fast paths. Section 3 runs the compiler of the book the project follows on our games and measures it on the chip. Section 4 is a cycle model of the P4, calibrated with micro-benchmarks and validated against the board. Section 5 is a per-cause analysis of the remaining interpretation and the changes it led to. Section 6 builds our own compiler in four stages, ending with the compiler running on the P4 under QuickJS. Section 7 adds sound. Section 8 describes the verification that kept every one of these changes honest, and section 9 says what the results mean and what comes next.

> [!summary]
> - **On the P4, code size and where code lives decide speed.** Regions of 32 blocks retire 6-7% fewer host instructions than regions of one block on x86, yet on the chip they first ran *slower* than the interpreter, because 3.5-4 MB of generated code executed in place from flash at about 20 MB/s. Executing from PSRAM with a 256 KB L2 cache turned the same regions into a 14-22% gain over regions of one block. The device fast paths then took another 26-45% off CPU time per frame.
> - **Program structure costs more than the backend.** The book's own compiler, run on Super Mario Land inside our runtime, took 414.6 µs per frame; the same Host IR through gcc 335.0 µs; our own C regions through gcc 207.2 µs. A calibrated cycle model of the P4 attributed the gap and found its largest single item: two 127-byte copies per call that ran byte by byte because one array sat at an odd offset. The model predicted 45.8 µs for aligning it, written down before the board ran it; the board measured 46.5 µs.
> - **Our own compiler beats gcc on the board.** Our region structure written as the book's Host IR and compiled by the book's RV32 backend, with region chaining, one entry routine per dispatcher call and a changed register-allocation option, runs all three games 4.6-7.7% faster than gcc in the same firmware, with every frame hash equal to the host's over 8,000 frames. The same compiler runs on the P4 under QuickJS, compiles regions into an executable alias of PSRAM (53 s for a 32-block region) and plays them with identical frames.
> - **Sound is sample-exact and audible.** The book's C sound unit, forked into our runtime, makes the same samples as the book's JavaScript unit over 5.5 million samples per game, the board makes the same samples as the host, and the PicoCalc plays them through I2S0 in PDM mode at exactly 32,768 Hz, paced by the audio clock. The user confirmed by listening that it works. It costs 58-121 µs per frame.

## 1. Where part 1 left off

### 1.1 The system in one paragraph

A Node.js recompiler reads a game's ROM and a set of training profiles, finds the game's code, cuts it into **blocks** (straight runs of SM83 instructions that end at a control transfer), and writes each block as a C function. `riscv32-esp-elf-gcc` 14.2 compiles that C into the firmware. A C **runtime** provides the rest of the Game Boy: the memory map and cartridge, the timer, the picture processing unit (PPU), and an **interpreter** generated from the same instruction table as the compiled code. A **dispatcher** (`runtime/gb_run.c`) decides at every block boundary which of the two engines runs next. The devices are lazy: each computes its state only when asked. The **horizon** is the earliest time at which an enabled interrupt can become pending or the frame ends; a compiled block runs only if its longest path finishes before the horizon, so both engines take every interrupt at the same instruction boundary. A device write that can move the horizon or change the mapped code sets **`resync`**, and compiled code returns to the dispatcher right after it.

### 1.2 The numbers at the end of part 1

After part 1's correction, compiled code took 11-40% less CPU time than the interpreter (CPU only, code in flash, 128 KB L2 cache, µs per Game Boy frame, compiled / interpreted):

| Game | CPU only | with the book's scalar `words` renderer |
|---|---|---|
| Metroid II | 588.1 / 945.2 | 1,795.1 / 1,996.7 |
| Super Mario Land (SML) | 419.6 / 698.0 | 1,409.4 / 1,650.4 |
| Super Mario Land 2 (SML2) | 1,183.2 / 1,333.3 | 2,298.0 / 2,288.0 |

A Game Boy frame lasts 16,742 µs (70,224 T-cycles at 4,194,304 Hz), so all three games already ran in real time with most of one core idle. The remaining work was not about reaching real time. It was about understanding the cost of each part on this chip well enough to make it small, and about the question the book raised: could a compiler of our own do better than gcc?

### 1.3 The book

The project follows *One Machine, Many Targets*, a book whose workspace is imported under `imports/one-machine-many-targets/book/` (version 4 since commit `85003ee`). The book specifies the SM83 executably, builds interpreters, template and block compilers from that specification, defines its own intermediate language, **Host IR** (Chapter 9), optimisation passes (Chapter 10) and an RV32 backend (Chapter 11), compiles whole games in **regions** (Chapter 13), and adds a sound unit (Chapter 14). It measures every engine with one unit, stated in its preface (§P.5):

> Speed in this book is a count, not a time. The **cost unit** is the host instruction retired on RV32IM [...]

This report returns to that sentence in section 3.5, because the chip disagreed with it in instructive ways.

### 1.4 Vocabulary used throughout

Several **engines** run the same game in the same firmware, selected by the console command `engine` (or `mode interp` for the interpreter alone). Their names recur in every section:

| Engine | What produces the RV32 code for the game's regions | Introduced |
|---|---|---|
| `interp` | nothing: the generated interpreter runs every instruction | GBRV-001 |
| `gcc` | our C regions (`recomp/emit.js`), compiled by gcc -O2 | GBRV-002 §2 |
| `book` | the book's region engine, in Host IR, through the book's RV32 backend | GBRV-002 Phase B (§3) |
| `bookc` | the same Host IR module, printed as C by the book's `toC`, compiled by gcc | GBRV-002 Phase B (§3) |
| `oursc` | *our* region structure written as Host IR, printed by `toC`, compiled by gcc (Stage 0) | GBRV-004 (§6.1) |
| `ours` | our Host IR through the book's RV32 backend and our own clean-ups (Stages 1-2) | GBRV-004 (§6.2-6.3) |
| `p4` | the `ours` compiler running on the P4 under QuickJS (Stage 3) | GBRV-004 (§6.4) |

Unless stated otherwise, a time in this report is a **board measurement** in µs per Game Boy frame from the firmware's benchmark: 3,000 frames of a fixed scripted input (the start keys of `tools/gbrv.py`, then a seeded random key sequence, `--monkey 77:500`), unpaced. "CPU only" means the renderer is `none`: the CPU, the devices and the dispatcher run, nothing is drawn. Host measurements count x86 instructions with cachegrind, because wall time on a shared development machine was too noisy. A **hash list** is the frame hash and cycle count after every frame of an 8,000-frame run; two engines are "identical" when their hash lists are equal line for line.

## 2. Region compilation

### 2.1 What one block call costs

In part 1 every block was its own C function, and every block ended by returning to the dispatcher (GBRV-002 design doc §2.1):

```
loop:
    service due events; check halted, stopped, EI, pending interrupts
    horizon = min(next_event, frame limit)
    b = lookup(bank, PC)                       hash, compare, maybe binary search
    if cyc + b.maxcyc <= horizon:
        PC = b.fn(g)                           indirect call
            inside: load 12 guest registers from g, run the block,
                    store the changed registers back, return the next PC
```

A block of Super Mario Land runs 4.3 SM83 instructions on average; its own work is a few dozen RV32 instructions. The round trip around it (the checks, the lookup, the indirect call, the loads and stores of the guest registers, the return) is of the same size. One dispatcher round trip ran 1.18 blocks on average; the extra 0.18 was a block looping on itself inside its function.

The idea of a **region** is to keep going without returning. If a block's successor is known when the code is compiled (a `JR` target, the fall-through of a conditional branch, a `CALL` target) and its code is in the same C function, the block can jump to it with `goto`. The guest registers stay in C locals, which gcc keeps in RV32 registers; nothing is stored, looked up or reloaded. The question is which blocks belong in one function. One function holding everything is slow to compile and, as section 2.5 shows, can defeat the C compiler. The book's answer (Chapter 13, §13.2) is to group blocks by where a training run of the game actually went.

### 2.2 Training heat and flow

Our training run is the profiling run part 1 already had: `tools/recompile-game.sh` plays each game with six seeded random key sequences of 20,000 frames on the interpreter, with a hook that sees every instruction. GBRV-002 added two record types to the profile files (`host/main.c`):

| Line | Meaning |
|---|---|
| `H bank pc n` | **heat**: the instruction at `bank:pc` started `n` times |
| `F bank pc bank pc n` | **flow**: `n` transfers of control from the instruction at the first address to the second |

Two details depart from the book on purpose. First, flow is recorded from the *transferring* instruction, not from the previous arrival. A transfer always ends a block, so its source is a block's last instruction and the edge maps exactly onto a block-to-block edge; the book's arrival-to-arrival edges skip blocks entered by falling through. Second, interrupts are left out. An interrupt can arrive before any instruction, and its return lands wherever it came from; part 1's correction showed what such edges do to block boundaries (they had cut SML's wait loops into one-instruction blocks). The runtime reports each interrupt dispatch through a hook `gb_t.on_irq(g, ret_pc)`, and the profiler records no flow into a handler and no flow for the matching return.

### 2.3 Grouping: `groupsOf`

`recomp/regions.js` implements the book's algorithm unchanged, with heat taken at a block's first instruction and flow taken from its last:

```
order = all blocks, hottest first (ties broken by key, so the output is deterministic)
for each block k0 in order, not yet in a group:
    group = [], todo = [k0]
    while todo is not empty and group has fewer than cap blocks:
        k = todo.shift()
        if k is taken: continue
        take k; append it to group
        append to todo the blocks next(k) not yet taken, where
            next(k) = k's known successors (weighted by their heat)
                      plus the places the training run went from k (weighted by count),
                      sorted by weight, highest first
```

A loop and the routines it calls tend to share a group; a block the training run never reached ends up last in a group or alone. This is the selection a trace compiler makes at run time, made before the game runs.

A block's **known successors** are the constant addresses its last instruction may continue at. `JP`, `JR`, `CALL` and `RST` give their target, the conditional forms add the fall-through, `RET cc` gives only the fall-through, and `RET`, `RETI` and `JP HL` give none, because the target is a run-time value. Banking adds one rule. A target in `0x4000-0x7FFF` resolves to the block of the *same* bank, and only from a block that itself lies in a switchable bank: the bank can change only through a write to the bank controller, which sets `resync`, and every direct jump checks for it. From bank 0, a target in `0x4000-0x7FFF` depends on the bank at run time and is not a known successor.

At a cap of 32 blocks per region, Super Mario Land's 1,599 blocks form 264 regions; the largest has 32 blocks, and 108 regions hold a single block (code the training run never reached, or reached once).

### 2.4 The region function

`recomp/emit.js` `emitRegion` writes each group as one C function. The listing below shows its shape with placeholder addresses and instructions (the generated code itself is derived from the ROM and stays out of this note):

```c
uint16_t gbrv_sml_rN(gb_t *g, unsigned entry) {
  uint32_t cyc = g->cyc, nb = 1;  uint16_t npc;
  uint8_t A = g->a, B = g->b, ...;  uint8_t FZ = g->fz, ...;  uint16_t SP = g->sp;
  switch (entry) { case 0: goto E0; case 1: goto E1; ... }   /* the dispatcher has checked this block fits */
again:                                                        /* a successor not known when compiling */
  if (g->resync || g->halted || g->stopped || g->ei_pending || (g->ime && (IE & IF & 0x1f))) goto out;
  switch (npc) { case X: goto L0; case Y: if (g->rom_bank == 3) goto L5; goto out; ... default: goto out; }
L0:                                                           /* arrival by a direct jump */
  if (g->resync || BEFORE(g->horizon, cyc + MAXCYC0)) { npc = X; goto out; }
  nb++;
E0:                                                           /* arrival from the dispatcher */
  ... the block's instructions, each with TICK(n) and its effect on the C locals ...
  if (npc == X) goto L0;                                      /* known successors inside the group */
  if (npc == Z) goto L1;
  goto again;
  ...
out:
  g->cyc = cyc; g->a = A; ...; g->sp = SP;                    /* every register any block of the group writes */
  g->stats.region_blocks += nb;
  return npc;
}
```

Each block has two labels. `E<i>` is its code; the dispatcher enters there through the entry index, because it has made the checks itself. `L<i>` is where a direct jump from another block of the region arrives: it repeats only the checks that can have changed. The per-bank tables now say, for each block, which region holds it and at which entry index (`{pc, maxcyc, entry, fn}`), and the dispatcher calls `g->pc = b->fn(g, b->entry)`.

Why are two checks enough on a direct jump, when the dispatcher makes seven? The argument (GBRV-002 design doc §5.3) goes through each of the dispatcher's checks:

- **Due events.** The previous block was allowed to run only if it finished by the horizon, which is at most `next_event`. If the next block also finishes by the horizon, no event falls due on the way. The horizon test covers this.
- **A newly pending interrupt.** Interrupt-flag bits are set by devices only at events, which lie beyond the horizon, or by a program's write to `IF` or `IE`, and every such write takes the slow path and sets `resync`. `IME` turns on only through `EI`, which always returns to the dispatcher, or through `RETI`, which has no known successor and therefore goes through `again`, where the full checks run.
- **`halted`, `stopped`, `ei_pending`.** These are set only by `HALT`, `STOP` and `EI`, which always end a block and return.
- **The block exists.** Known successors are resolved when compiling.

### 2.5 A trap: the C compiler's inlining budget

The first timing sweep made Metroid II and SML2 *slower* with larger regions; SML2 took 0.719 s on the host for 20,000 frames with one block per region and 1.451 s with 32. The cause was gcc, not the regions. Every guest memory access is `gb_read8` or `gb_write8`, a `static inline` page-table lookup, and gcc stops inlining into a function once that function has grown past its budget for large functions. Compiling Metroid II's regions to assembly showed 1,477 out-of-line calls to `gb_read8` and 1,144 to `gb_write8`. Marking both `__attribute__((always_inline))` (`GB_ALWAYS_INLINE` in `runtime/gb.h`) brought the counts to 0. A region compiler that hands its output to a C compiler inherits that compiler's heuristics, including the ones tuned for hand-written code.

### 2.6 On the host, regions behave as the book says

x86 instructions per frame (including drawing with the `words` renderer, 3,000 frames):

| Game | interpreter | cap 1 | cap 8 | cap 32 | cap 128 |
|---|---|---|---|---|---|
| Super Mario Land | 374,201 | 317,838 | 299,338 | 295,786 | 295,117 |
| Metroid II | 460,129 | 378,912 | 357,818 | 353,567 | 351,426 |
| Super Mario Land 2 | 532,802 | 427,281 | 407,263 | 402,940 | 403,502 |

Most of the gain arrives by a cap of 8 and nearly all of it by 32, as in the book's Chapter 13, whose table for its test game `snake` (version 4 of the book, §13.2) gives 18.67, 13.62, 9.90 and 10.17 RV32 instructions per awake M-cycle for caps 1, 8, 32 and unlimited. Blocks per dispatcher call rose from 1.18 at cap 1 to 4.8-5.8 at cap 32.

### 2.7 On the chip, instruction fetch decides

The first board measurement contradicted the host. With regions, compiled code ran *slower* than the interpreter, even at a cap of 1 (GBRV-002 diary Step 3). The reason is where the code ran from. The recompiled code of a game is 3.5-4 MB. The firmware executed it in place through the cache from flash, in DIO mode at 80 MHz (about 20 MB/s), behind a 128 KB L2 cache. The interpreter is a small loop that stays in the 16 KB L1 instruction cache. Regions made the image larger (each region carries its own entry switch, `again` switch and exit code) and interleaved hot blocks with cold ones, so compiled code took more cache misses, each of them expensive.

Two lines in `firmware/sdkconfig.defaults` (commit `5b58576`) changed that. `CONFIG_SPIRAM_XIP_FROM_PSRAM=y` copies the program into the PSRAM (200 MHz, hex mode) at boot and executes it from there, and `CONFIG_CACHE_L2_CACHE_256KB=y` doubles the L2 cache, at the price of internal RAM (106 KB of internal heap remained at that point). CPU only, µs per frame, compiled / interpreted:

| Configuration | Metroid II | Super Mario Land | Super Mario Land 2 |
|---|---|---|---|
| part 1: flash, 128 KB L2, one block per function | 588.1 / 945.2 | 419.6 / 698.0 | 1,183.2 / 1,333.3 |
| flash, 128 KB L2, cap 1 | 1,058.9 / 933.0 | 494.5 / 694.8 | 1,681.7 / 1,322.1 |
| flash, 128 KB L2, cap 32 | 1,849.5 / 933.1 | 621.5 / 694.8 | 2,498.3 / 1,322.0 |
| PSRAM, 128 KB L2, cap 32 | 501.9 / 904.3 | 310.8 / 674.4 | 787.7 / 1,278.2 |
| PSRAM, 256 KB L2, cap 1 | 435.0 / 903.4 | 352.7 / 674.3 | 659.1 / 1,278.2 |
| PSRAM, 256 KB L2, cap 8 | 351.1 / 903.9 | 281.4 / 674.0 | 571.3 / 1,278.1 |
| **PSRAM, 256 KB L2, cap 32** | **346.9** / 904.3 | **275.4** / 674.2 | **567.9** / 1,278.1 |

Read the table by rows. On flash, a larger cap made every game slower; on PSRAM with the larger L2 it made every game faster, and regions of 32 blocks took 14-22% less CPU time than regions of one block. The interpreter column barely moves, because the interpreter's code fits in the L1 cache in every configuration. The same machine code, retiring the same instructions, varied by a factor of 5.3 (Metroid II, cap 32: 1,849.5 against 346.9 µs) depending only on the memory it was fetched from and the size of the cache in front of it.

The same commit made the PIE renderer the default (part 1's open item: drawing with the P4's SIMD extension, pixel-identical to `words`). With it, a whole frame cost 798.1 / 629.3 / 926.7 µs compiled for Metroid II / SML / SML2, 3.8-5.5% of one core.

### 2.8 Device fast paths

With the CPU cheaper, the devices became the larger cost. The book's §13.4 measures its devices, written as its reference machine writes them, at several times the CPU's cost, and reduces them with three options: examine the STAT interrupt line only when a source is selected (`quiet`), bring the PPU to the end of a line in one step (`lines`), and copy OAM DMA from work RAM a word at a time (`dma`). A survey subagent compared each option with our runtime and prototyped each change as a compile-time switch in a copy of the runtime (GBRV-002 `reference/02-...`, `scripts/09-device-fastpaths-prototype.patch`). x86 instructions saved per frame, CPU only:

| Change | SML | Metroid II | SML2 |
|---|---|---|---|
| 1. Cartridge mapping: remap only the half that changed, mask instead of `%`, map enabled cartridge RAM for writes | 2.7k | 5.7k | 27.9k |
| 2. The OAM DMA wait loop in HRAM in one step | about 6.6k | about 6.6k | about 6.6k |
| 3. PPU: a whole line per step, a mode-change check, `quiet` | 6.3-6.9k | | |
| 4. OAM DMA as one `memcpy`, also from cartridge RAM | 1.7k | | |

Two of the book's options did not transfer as written. `quiet` alone made SML slower: it selects the LYC source, and the larger `stat_update` stopped being inlined. And the book's DMA shortcut covers only copies from work RAM, while SML2 copies its sprites from cartridge RAM. SML2's 367 cartridge-RAM writes per frame (its stack lives there) all took the slow path before change 1.

All four changes became permanent in commit `7384567`:

| Measured | Metroid II | SML | SML2 |
|---|---|---|---|
| host, CPU only, x86 instructions per frame | 86,378 → 63,994 | 62,936 → 45,158 | 162,498 → 95,867 |
| board, CPU only, µs per frame | 346.9 → 251.0 | 275.4 → 203.7 | 567.9 → 314.6 |
| board, whole frame with `pie`, µs | 798.1 → 696.0 | 629.3 → 558.0 | 926.7 → 671.9 |

The survey also found a **timing convention difference**. The book applies a device's change point once time is *past* it; our runtime applies it when time *reaches* it. In our runtime STAT, LY and IF changes are therefore seen, and interrupts taken, one M-cycle earlier than in the book; after the LCD is turned on, the book's VBlanks come 36 T-cycles later than ours. None of our checks can see this, because they compare our engines with each other. Which convention matches the hardware is still open (section 9.5).

The key points of this section:

- A region compiler removes dispatcher round trips: blocks per call rose from 1.18 to 4.8-5.8, and host instruction counts fell 6-7% against regions of one block and 21-24% against the interpreter.
- On the P4, the same regions of 32 blocks ran 2.0-3.7 times slower from flash than from PSRAM behind the same 128 KB L2 cache. A change that retires fewer instructions but makes the image larger can lose on this chip, and did.
- A compiler used as a backend brings its own limits: gcc's inlining budget silently undid the bus fast path until it was forced.
- Device code, once the CPU is compiled, is the next large cost; the book's options helped, adapted to our runtime and its games.

## 3. The book's compiler on the chip (Phase B)

### 3.1 Host IR and the book's pipeline

The book compiles a game through its own toolchain, all of it JavaScript (GBRV-002 design doc §10, `reference/01-...`):

```
train (the book's reference machine, FullMachine)   → entries, heat, flow
gameBlocks                                          → basic blocks
groupsOf(…, 32)                                     → groups
regions(…) / hosted()                               → one Host IR function per group
passes O2 (lib/hir/passes.js)                       → optimised Host IR
RV32 select → register allocation → clean-up → emit → an image for the book's RV32 interpreter
```

**Host IR** is a low-level intermediate language. A function is a set of basic blocks over 32-bit values; locals become SSA values and block parameters in the first pass; loads and stores carry a memory region (`state`, `ram`, or `io`, which the passes never cache or move); calls to **host functions** stand for code outside the module, and their bodies only tell the passes what memory they may change; branches carry likelihood hints. Instruction semantics come from the book's executable SM83 specification through a specializer, so the compiled code and the specification cannot disagree about an instruction. The backend is the book's own: instruction selection, a frequency estimate, a register allocator and an emitter, "with nothing from outside the book between the IR and the bytes" (Chapter 11). Measured in the book's unit, it retires 0.91-1.27 times clang's instructions on the same IR, and 0.80-1.16 times with a profile (Chapter 11, as summarised in GBRV-003 design doc §2.1).

A survey subagent ran this pipeline, unchanged, on our three ROMs. Every one of 300 frames per game matched the book's reference machine in the book's RV32 interpreter. The images were large (SML: 1.43 MB of text and 0.78 MB of data; SML2: 3.13 MB and 4.91 MB), took 42-127 s and 1.2-2.0 GB of memory to build, and were laid out for the book's simulator (text at address 0, data at 0x100000).

### 3.2 Design (ii): the book's CPU inside our runtime

Two integrations were possible. In design (i) the book's whole machine, devices included, would replace our runtime; that could not match our frame hashes, because of the timing convention difference of section 2.8 and because the book has no serial port. In design (ii), chosen, only the book's CPU regions run, as a **slice** called from our dispatcher, and they reach our C devices through two host functions. Our CPU matches the book's specification to the T-cycle of every memory access (part 1's oracle test), so design (ii) can reproduce our hash lists exactly.

```mermaid
flowchart LR
    D["gb_run_frame<br/>(our dispatcher)"] -->|"g->slice(g)"| S["gbx_slice (hir/gbx.c)<br/>copy registers + 127 B HRAM in<br/>T = 0, horizon in M-cycles"]
    S --> R["the book's region code<br/>(Host IR → RV32)"]
    R -->|"dev_rd / dev_wr"| W["gbx_dev_rd / gbx_dev_wr<br/>gb_read8 / gb_write8, then after():<br/>IE, IF, bank mod rom_banks"]
    W --> DEV["our C devices<br/>(gb_core.c, gb_ppu.c)"]
    R -->|return| S2["copy registers + HRAM back"] --> D
    style R fill:#ffe9a8
    style DEV fill:#cfe8ff
```

The C code between the two sides, `hir/gbx.c`, is called the **glue** in the tickets. A slice copies the guest registers into the image's state array, the interrupt registers, the bank and 127 bytes of HRAM in, runs the image, and copies everything back. Every device access in the image calls our `gb_read8`/`gb_write8` and then `after()`, which refreshes the image's copies of IE, IF and the bank, the last with a division (`g->rom_bank % g->rom_banks`).

Two pieces made this run on the P4. A fork of the book's instruction selection (`hir/rv32/select.js`) keeps data addresses symbolic, so the image can be linked anywhere: 8,219 constants that are data addresses became symbols, and the printed assembler, linked at a different data address, reproduced the book's image byte for byte. And `hir/asm.js` prints the allocated machine functions as GNU assembler text, which `riscv32-esp-elf-gcc` assembles into the firmware. On x86, a flat-C printing of the same module ran inside our runtime identical to our hash lists on all 8,000 frames of all three games (commit `1678dbc`); on the board, SML's image matched the host on all 8,000 frames.

### 3.3 Three engines, one module, one firmware

To separate the book's backend from the book's program structure, the same optimised Host IR module was printed twice: through the book's RV32 backend (engine `book`) and through the book's C printer `toC`, compiled by riscv32 gcc at the firmware's `-O2` (engine `bookc`). Both images, our gcc regions and the interpreter were linked into one firmware, and each engine was checked against the host's 8,000-frame hash list ("0 differ") before it was timed. SML, µs per frame (GBRV-002 diary Step 8):

| Engine | CPU only | with `pie` drawing |
|---|---|---|
| `gcc` (our C regions) | **207.2** | 561.8 |
| `bookc` (the book's Host IR, `toC`, gcc) | 335.0 | 694.4 |
| `book` (the book's Host IR, the book's backend) | 414.6 | 784.8 |
| `interp` | 611.3 | 970.3 |

The two differences have names:

```
book  − bookc = 414.6 − 335.0 =  79.6 µs   the backend: same module, book's backend vs gcc (+24%)
bookc − gcc   = 335.0 − 207.2 = 127.8 µs   the structure: the book's regions and glue vs ours, both through gcc
```

The structure cost more than the backend. The structure's candidates were listed but not separated at the time: the per-slice copies, `after()` with its division after every device access, slices that ran nothing (43% of SML's calls into the image on x86: no block at the PC, or the block did not fit before the horizon), guest registers kept in a state array across device calls, and code size: 1.07 MB of text for the book's image against about 392 KB for our gcc regions of the same game.

### 3.4 Why the book's unit did not predict this

The user asked why the book had not seen these costs (GBRV-002 diary Step 9). The answer lies in the cost unit of §P.5 and what it leaves out. Four properties of the count, each reasonable for the book's purpose, hide what the chip charges for:

1. **The memory system is not priced.** A count charges a load from the L1 cache the same as a load that misses to PSRAM, and an instruction fetched from the L1 instruction cache the same as one fetched from flash 64 bytes at a time over two wires. Section 2.7's factor of 5.3 is invisible to it.
2. **The book's workloads fit in the caches.** Its test games, `snake` and `breakout`, compile to 77-82 KB of region code (§13.6); they would not see a cache miss even on hardware. Our commercial games compile to megabytes.
3. **Device work and the boundary are not counted.** Chapter 13: "Their instructions are not counted, so a cost per M-cycle there is the CPU's alone." On the chip, the glue, the copies at each slice and the empty slices are paid in full.
4. **The baseline shares the structure.** Chapter 11 compares the book's backend with clang compiling the *same* IR. Two backends on one structure cannot reveal that the structure is the larger cost.

The book chose counts because they are exact, repeatable and attributable to every instruction. The next ticket set out to keep those three properties while charging what the P4 charges.

## 4. A calibrated cycle model of the P4 (GBRV-003)

### 4.1 What it models

GBRV-003 built `costmodel/`, a program that answers "how many cycles of the P4's 360 MHz HP core will this take?" without the chip. Its central design decision (design doc §4.1) is to model **the firmware's own ELF**. The ELF already contains every engine, compiled with exactly the firmware's compiler, flags (including `-fno-jump-tables`, which turns every `switch` in region code into compare chains) and link order, and every symbol sits at the address the chip runs it at, so cache sets and conflicts are the chip's. The model loads the ELF, calls the firmware's own functions (`gb_init`, `apply_mode`, `gb_run_frame`, ...) by symbol, and replays the benchmark's frame loop. Calling the firmware's `gb_frame_hash` after every frame and comparing it with the host's hash list proves the model executes the same program.

```
 firmware ELF ──► elf.js: segments at their addresses, symbols
 ROM, heap addresses (`cal info`) ──► gbrun.js: the benchmark driver, calls firmware functions by symbol
                                          │
                       rv32p4.js: executor (fork of the book's rv32-interp.js), RV32IMFC + Zicsr
                                          │ per instruction: issue, operands, fetch / load / store addresses
                 ┌────────────────────────┴─────────────────────────┐
     memsys.js + cache.js: address map,                 bpred.js: BHT, BTB, RAS
     L1 I 16 KB 4-way, L1 D 64 KB 2-way,                 hazards by producer
     L2 256 KB 8-way, 64 B lines, PSRAM / flash / SRAM
                 └────────────────────────┬─────────────────────────┘
                     cycles by event class, per function and per group ──► report
```

The core is in-order and scalar, so the model charges each instruction one issue cycle plus the stalls it causes or suffers, and the stalls are additive. In the design each stall was a latency; in the implementation every cycle is charged to an **event class** with a fixed cost per event (`retire`, `hz.load`, `br.nobtb`, `br.mis`, `ret.miss`, `jalr`, `i.l2`, `i.psram`, `i.flash`, `d.l2`, `d.psram`, ...). That makes the total linear in the event counts, so the costs can be fitted by least squares and every residual reported, and it makes every cycle attributable to an instruction, a function and a cause.

### 4.2 Calibration: kernels only

Calibration used only **micro-benchmarks**: loops written in assembler, so that the count and kind of every instruction is known. They live in the firmware as a console command, `cal`, which runs a kernel between frames on the emulation core and reports the core's counters around it (`mcycle`, `minstret`, mispredictions, conditional branches, stores, and the cache controller's per-bus hit and miss counters). Pipeline kernels run from the L1 caches (dependent and independent ALU chains, load chains, multiply and divide chains, taken and not-taken branches in groups of 4 to 64, calls nested 1 to 8 deep, indirect jumps, compressed against 32-bit encodings); memory kernels chase pointers through a scrambled permutation of cache lines over footprints from 16 KB to 4 MB in internal SRAM, PSRAM and read-only data, and execute straight-line code of a chosen size.

The parameters (`costmodel/params/p4-v1.json`) were fitted by non-negative least squares over 196 kernels (rms error 2.0%, worst 13.2%) and frozen before any game ran in the model. A selection, in cycles at 360 MHz:

| Event | Cost |
|---|---|
| any instruction (RVC costs nothing extra) | 1 |
| load-use at distance 1, mul-use | 1 |
| taken branch, BTB hit / BTB miss | 0.005-0.93 (by distance to the previous taken transfer) / 2.00 |
| conditional branch mispredicted | 3.66 |
| return predicted / mispredicted (4-entry RAS) | 0.55 / 4.14 |
| indirect jump (not a return) | 3.45 |
| L1 I miss: L2 hit / PSRAM / flash | 12.2 / 164.2 / 1,397 |
| L1 D load miss: L2 hit / PSRAM / internal SRAM | 8.2 / 154.4 / 9.0 |
| ROM `memcpy` of 127 bytes, pointers equally aligned / not | 136.8 / 650.3 |

The last row matters in section 4.4. A few kernels the model cannot represent were excluded from the fit and reported, for example a loop of never-taken branches that the chip mispredicts twice per iteration while every branch-history index function tried predicts once.

### 4.3 Validation without refitting

The rule (design doc §7.1) was that parameters are frozen before any game is modelled, and that a parameter changed after a validation result is seen requires both versions and both results to be kept. Every configuration was a firmware build measured on the board and modelled from its own ELF, with the same 3,000 frames. µs per frame, a subset of the 24 runs (`various/validation-table.txt`):

| Run | Board | Model | Error | Board instr/frame | Model instr/frame |
|---|---|---|---|---|---|
| V0 SML gcc | 208.1 | 205.0 | −1.5% | 49,740 | 49,490 |
| V0 SML book | 416.0 | 400.3 | −3.8% | 92,937 | 92,559 |
| V0 SML bookc | 337.6 | 314.0 | −7.0% | 77,715 | 77,386 |
| V0 SML interp | 630.8 | 626.9 | −0.6% | 166,032 | 165,515 |
| V0 Metroid II gcc | 259.8 | 251.2 | −3.3% | 60,192 | 59,996 |
| V0 SML2 gcc | 320.6 | 320.5 | 0.0% | 82,206 | 81,974 |
| L2 128 KB, SML bookc | 611.3 | 476.2 | **−22.1%** | 77,887 | 77,386 |
| flash XIP, SML bookc | 496.1 | 354.1 | **−28.6%** | 77,814 | 77,386 |

The criterion was about order and ratios more than absolute time. Pairs of runs whose board times differ by less than 2% count as ties:

| Set | Runs | Pairs (ties) | Same order | Ratio error > 15% | Worst ratio error |
|---|---|---|---|---|---|
| V0 (the normal firmware) | 8 | 28 (0) | 27 of 28 | 0 | 7.0% |
| V0 + the aligned-HRAM build | 12 | 66 (2) | 63 of 64 | 0 | 8.5% |
| + L2 128 KB | 18 | 153 (6) | 144 of 147 | 44 | 28.3% |
| + flash XIP (all) | 24 | 276 (11) | 253 of 265 | 92 | 40.1% |

At the normal 256 KB L2, every game run is within 7.9% of the chip, rankings hold and no ratio is off by more than 8.5%; the model's instruction counts agree with `minstret` within 0.7%. With a 128 KB L2 the model is 8-22% too fast, and with code in flash 7-29% too fast: whatever the L2 does on the chip beyond an 8-way LRU cache holding core 1's lines, it costs little when misses go to PSRAM at 256 KB and a lot otherwise. The replacement policy is not the reason (random, PLRU and FIFO moved the model further away), and the LCD task's traffic on core 0 accounts for 18-21 µs of it at 128 KB, not the rest.

### 4.4 The HRAM alignment finding

The model's most useful result came from a disagreement in *instructions*, not cycles (GBRV-003 diary Step 7). For `bookc`, the board's `minstret` said 77,714 instructions per frame and the model 60,666. The difference had a signature: on the board, 4,246 more conditional branches, 4,494 more stores and 8,575 more L1 data accesses per frame. That is a byte-copy loop moving about 4 KB per frame. The glue copies 127 bytes of HRAM into the image and back at each slice, 32 copies per frame. `gdb` on the ELF gave `offsetof(gb_t, hram)` = 0xa845, an odd offset, and the ROM's `memcpy` copies words only when both pointers are equally aligned. The model runs the ROM's `memcpy` as a stub with a calibrated cost, and the calibration kernels had measured it with aligned buffers only.

The firmware gained `memcpy` kernels with misaligned pointers (the 650.3-cycle row above) and a build option `GB_HRAM_ALIGN`. With the parameters frozen, the model predicted the effect of aligning HRAM for every engine, and the prediction was committed (`25de25a`) before the aligned build was flashed. SML, µs per frame:

| Engine | Board before | Board after | Board change | Model change (predicted) |
|---|---|---|---|---|
| `gcc` | 208.1 | 208.2 | +0.1 | +0.2 |
| `book` | 416.0 | 371.1 | −44.9 | −42.6 |
| `bookc` | 337.6 | 291.1 | **−46.5** | **−45.8** |
| `interp` | 630.8 | 630.8 | 0.0 | 0.0 |

The prediction held within 0.7 µs for `bookc` and 2.3 µs for `book`, and correctly predicted no change for the engines that do not copy HRAM. Aligned HRAM became the default in `runtime/gb.h` (commit `5760757`).

### 4.5 Glue or structure: the answer

With per-function attribution, the model split the `bookc` − `gcc` gap (SML, V0 firmware, µs per frame):

| Group | `gcc` | `bookc` | `book` |
|---|---|---|---|
| compiled code (regions or image) | 101.0 | 152.5 | 233.6 |
| glue (slice, `after`, device wrappers, HRAM copies) | | 80.1 (copies 57.9) | 80.8 (copies 57.8) |
| dispatcher | 25.2 | 4.9 | 5.1 |
| devices | 61.7 | 59.0 | 59.5 |
| interpreter (what the engine cannot run) | 14.4 | 11.1 | 12.0 |
| driver and other | 2.6 | 6.3 | 9.3 |
| **total, model (board)** | **205.0 (208.1)** | **314.0 (337.6)** | **400.3 (416.0)** |

The model's gap of 109.0 µs (board 129.5) is 51.5 µs of structure (the book's regions execute 29,617 instructions per frame against our 21,326, with more L2 instruction fetches) and 59.8 µs of glue, of which 57.9 µs are the HRAM copies, 45 µs of that the byte-by-byte copying. After alignment the board gap is 83 µs; in the model, 51.5 µs of it is the book's generated code and 14.1 µs the remaining glue.

### 4.6 Limits

The model is a tool for comparing variants at the normal 256 KB L2; it is not a simulator of the whole chip. It leaves out core 0 (the LCD task's PSRAM reads and DMA cost 3.1-6.5 µs per frame at 256 KB), interrupts on core 1 (230-710 instructions per frame), the L2's behaviour under pressure, and the PIE renderer, which its executor does not implement. Its branch predictor mispredicts 17-20% less often than the chip's, under 1% of a frame. And it was calibrated before the sound unit existed: on later firmware with sound on, its absolute numbers are 8-9% under the board, while its differences between engines still held (section 6.3).

The key points of this section:

- A modelled cycle count keeps the virtues of the book's count (exact, repeatable, attributable) and adds what the chip charges for: misses by memory, mispredictions, hazards.
- Calibrating only on kernels and validating on whole games without refitting made the validation meaningful; committing a prediction before the board run made it a test.
- The model found the largest single item of the 128 µs, one misaligned array, from an instruction-count mismatch the calibration had not anticipated.
- It is accurate where L2 misses are cheap and few, and 8-29% optimistic where they are not.

## 5. Track A: faster C regions (GBRV-004)

GBRV-004 split the next work into two tracks. Track A keeps gcc as the backend and removes measured costs from the runtime, the recompiler and the emitted C. Track B (section 6) builds our own compiler. Track A started with measurement, because a guess about where compiled mode still spent its time had already been wrong once.

### 5.1 Why compiled mode still interprets: a per-cause analysis

Compiled mode still ran 5-6.5% of its T-cycles in the interpreter (`compiled_share` 0.9354-0.9503). To find out why, a design subagent copied `gb_run_frame` into `scripts/02-coverage-run.c` and, at every place the dispatcher calls the interpreter, classified the reason and charged the whole interpreted run to it. The copy was first checked to decide exactly as the original: its 8,000-frame hash list equals the reference for all three games. The causes:

| Cause | Test at the interpreter call |
|---|---|
| `ram_hram`, `ram_other` | PC in HRAM / elsewhere in RAM (code in RAM is never compiled) |
| `horizon_refused` | a block starts at PC but does not fit before the horizon |
| `irq_return_mid_block` | PC is inside a block, and an interrupt was dispatched at this PC |
| `resync_bank`, `resync_other` | PC is inside a block; the previous run stopped here because `resync` was set, with / without a ROM bank change |
| `horizon_continuation` | PC is inside a block; the previous run stopped here at the horizon |
| `rom_not_in_any_block` | PC is in ROM but in no block: discovery missed it |
| `after_ei` | the one instruction the dispatcher interprets after `EI` |

T-cycles turned out to be the wrong unit: the OAM DMA wait loop in HRAM accounts for 74% of SML's interpreted T-cycles, but the interpreter already skips that loop in one step. So the same binary ran under callgrind with each cause's interpreter calls routed through their own non-inlined function, and the cost was measured in **host instructions**, as a share of the whole run loop (CPU and devices):

| Cause | SML | Metroid II | SML2 |
|---|---|---|---|
| `resync_bank`: the rest of a block after a ROM bank switch | 2.14% | 5.29% | **14.04%** |
| `ram_hram`: the OAM DMA routine in HRAM | 1.92% | 1.46% | 1.00% |
| `horizon_refused` | 0.49% | 0.00% | 0.02% |
| `mid_block_other` + `after_ei` (the `EI` pattern) | 0.35% + 0.34% | 0 + 0.00% | 0.06% + 0.06% |
| `irq_return_mid_block` | 0.31% | 0.00% | 0.01% |
| `rom_not_in_any_block`, `ram_other` | 0, 0 | 0, 0 | 0, 0 |
| **all interpretation** | **5.57%** | **6.76%** | **15.21%** |

The result overturned the expectation. Discovery had found every ROM instruction these runs executed; no game ran code in work RAM. Most interpretation came from **bank switches**: a write to the bank controller sets `resync`, the block stops right after it, and the rest of the block, up to its next transfer, is interpreted. Games switch banks from helper routines in bank 0, which could safely run on through the switch. SML2 interpreted 35 such continuations per frame and spent 14% of its run loop on them.

Three more measurements shaped the plan. The dispatcher's own code was 12.5% of SML's host instructions (182,311 region calls ran 1,225,725 blocks, 6.7 blocks per call). Region code size against training heat showed how much compiled code never runs: SML2's 942 regions hold 920.3 KB of RV32 text, of which 608 regions (301.6 KB) never executed in training, while the hottest 96 regions (387.2 KB) cover 99% of block executions. And every interrupt handler in the three games pushes `AF` within its first three instructions, so all four flags are live wherever an interrupt can be dispatched; skipping flag stores at region exits (item A7) would save at most 1% and was dropped with that evidence.

### 5.2 The changes

**A1: a bank switch no longer stops code running in bank 0.** `resync` became a bit set:

```c
enum {
  GB_RESYNC_ALL  = 1,   /* every engine stops: an interrupt may be pending, next_event moved, or bank 0 moved */
  GB_RESYNC_ROMX = 2,   /* the bank at 0x4000-0x7FFF changed: code running there stops; bank-0 code may continue */
};
```

A block whose code lies entirely below 0x4000 now tests only `GB_RESYNC_ALL` after a write; a banked block tests any bit. The argument: bank 0 does not move when the upper bank switches, its reads of 0x4000-0x7FFF go through the page table that the bank-controller write has already updated, and a bank-0 block's direct successors are all in bank 0, while banked code is entered only through `again`, whose switch compares `g->rom_bank` explicitly.

**A2: one test per direct jump.** Every direct jump tested `g->resync || BEFORE(g->horizon, cyc + MAXCYC)`: two loads and two branches per block executed. A write that sets `GB_RESYNC_ALL` now also pulls the horizon down to its own access time:

```c
static inline void gb_resync_all(gb_t *g, uint32_t cyc) { g->resync |= GB_RESYNC_ALL; g->horizon = cyc; }
/* the L-check of every block */
if (BEFORE(g->horizon, cyc + MAXCYC)) { npc = PC_OF_BLOCK; goto out; }
```

After a clamp, `g->horizon` is at most the write's time, which is at most `cyc`, so the test is true and the region leaves before the next block, as `resync` made it do before. The dispatcher sets the horizon afresh before every run, so a clamp never outlives the run that made it.

**A3: the OAM DMA routine as one step.** Every game copies a short routine into HRAM and calls it once per frame, because during an OAM DMA the CPU can only run from HRAM. It is the standard sequence documented in the Pan Docs: load the source page into A, write it to `0xFF46` with `LDH` (which starts the DMA), load a count into A, decrement it in a `DEC A / JR NZ` loop until the DMA is over, and return. The dispatcher made about four round trips through it per frame, each with an interpreter run. A3 recognises the routine at a PC in HRAM and, if it ends before the horizon, performs the DMA write at the T-cycle the interpreter would, pops the return address at the times `RET` would, sets the registers and flags as after the last `DEC A`, and advances the clock by the routine's exact length. The access times come from the instruction table (`recomp/sm83.js`), not from a hand count.

**A5: a block entry two instructions after `EI`.** After `EI` the dispatcher interprets exactly one instruction, because `IME` turns on after it; the instruction after that was inside the block that started after `EI`, so the interpreter ran to that block's end. Discovery now makes it a leader.

**A4, part 1: one-block regions without switches.** A region of one block (SML 108, Metroid II 266, SML2 569 of them) carried an entry switch and an `again` path that repeat what the dispatcher does anyway. Such a region is now emitted as a single block.

### 5.3 Two failures only measurement exposed

Every change passed the same gate before it was kept: `make cpu-test`, lockstep with 0 failures, compiled equal to interpreted over 8,000 frames, and the six reference hash lists (frame, hash and cycles, saved before Track A started) identical. Two changes passed that gate while being wrong in a way no correctness check could see.

**A leftover bit made SML worse.** The first version of A1 cut host instructions per frame on SML from 45,627 to 45,351, a small gain, but the interpreter's statistics went the other way: over 8,000 frames, `interp_insns` rose from 808,527 to 959,660. A `GB_RESYNC_ROMX` bit set by a bank-0 helper stayed set after `again` entered banked code, and that banked block then stopped at its first IO write (its post-write test checks any bit), leaving the rest of the block to the interpreter. Clearing `resync` in `again`, after its own test (at that point only `ROMX` can be set, and it means nothing there), fixed it: `interp_insns` fell to 737,674 and host instructions to 44,281. The frames were identical in both versions; only the counter showed the difference.

**A fast path never fired.** The first version of A3 followed the design doc's sketch, which matched the routine starting at the `LDH` write. All checks passed and host instructions rose slightly (43,213 → 43,305 on SML). A temporary counter printed `A3DBG calls 11897 match 0 fits 0` for SML, and 11,892 and 11,456 calls with 0 matches for the other two games: the games' routines begin with the two-byte `LD A, page` *before* the `LDH`, so the routine is entered there. Matching that form, A3 fired, and host instructions fell 0.8-1.6%. The lesson recorded in the diary: a fast path that never fires passes every correctness gate; count that it fires.

A third issue was a cost, not an error. With A3 written inline at the top of `gb_interp_run`, which the dispatcher calls for every interpreted run, interpreter-only mode cost about 5% more (SML: 126,125 → 132,204 host instructions per frame). Moved into a separate `noinline` function called only for a PC in HRAM, it costs 127,444. An inline fast path in a hot entry function costs every caller, even when it never fires for them.

### 5.4 A latent bug found by a second engine

Track B's Stage 0 (section 6.1) re-implements the same region structure from the same rules. While mirroring A1 and A2, its author wrote a scan (`scripts/24-romx-tail-check.js`) for an edge case and found real instances: banked blocks that *end* with a write through `HL`, `DE` or `BC` and fall through to a known successor in their region (7 in SML, 9 in Metroid II, 9 in SML2). `emit.js` tested `resync` only after a write that was not the block's last instruction, relying on the next direct jump's check. Since A1 that check tests only `GB_RESYNC_ALL`, and since A2 only the horizon, which a `ROMX` write does not clamp. If such a write had switched the bank, the region would have run on into the old bank's next block. No recorded run took that path, so every hash list matched; A1's argument ("a banked block leaves right after any write that may switch banks") was false for these blocks. The fix (`b07076b`) emits the test after a block's last instruction too (32, 26 and 25 such tests in the three games), at a cost of 1-16 host instructions per frame. The author of A1 had reviewed the post-write tests and the jumps, but not a block that ends on a write; an independent implementation of the same rules found it.

### 5.5 Results

x86 instructions per frame, CPU only, after each item; every row passed the gate:

| Item | SML | Metroid II | SML2 |
|---|---|---|---|
| baseline | 45,627 | 64,631 | 96,798 |
| A1 bank switch does not stop bank-0 code | 44,281 | 60,802 | 87,534 |
| A2 one test per direct jump | 43,213 | 59,232 | 85,877 |
| A3 the OAM DMA routine as one step | 42,542 | 58,512 | 85,190 |
| A5 a leader two instructions after `EI` | 42,322 | 58,507 | 85,160 |
| A4 part 1 one-block regions without switches | 42,053 | 58,271 | 84,826 |
| fix (resync after a block's last write), A3 out of line | 42,052 | 58,300 | 84,839 |
| **change** | **−7.8%** | **−9.8%** | **−12.4%** |

The per-cause measurement predicted where the gains would be: SML2, with the most bank switches, gained most. RV32 region text shrank by 6-7.5% (SML 371.3 → 349.1 KB, Metroid II 559.0 → 520.9 KB, SML2 920.3 → 851.6 KB). On the board, with aligned HRAM now the default (µs per frame, CPU only, against GBRV-003's V0 runs of the same input):

| Game | before Track A | after Track A (`gcc`) |
|---|---|---|
| SML | 208.1 | **188.3** (−9.5%) |
| Metroid II | 259.8 | **218.8** (−15.8%) |
| SML2 | 320.6 | **259.5** (−19.1%) |

Track A gained more on the chip than on the host (−9.5 to −19.1% against −7.8 to −12.4%), because it removed code as well as executed instructions, and code size costs more on the P4. Interpreter-only mode became 1.9-2.1% slower on the chip; it is not the shipping path and was not investigated further. Two board-only items remain: moving never-executed blocks into a cold section (A4 part 2) and placing hot regions in internal RAM (A6). SML2's 99% hot set, 362 KB after Track A, still exceeds the 256 KB L2.

The key points of this section:

- Measure the cause before choosing the cure: the expected cause (missing code) was zero, and the actual one (bank switches) was 2-14%.
- Choose the unit that measures cost: T-cycles pointed at a loop that was already free; host instructions pointed at the bank switches.
- Correctness gates cannot see performance bugs. A leftover bit and a pattern that never matched both passed every check; statistics and counters exposed them.
- A second, independent implementation of the same rules is a review: it found a latent correctness bug that no recorded run triggered.

## 6. Our own compiler (Track B, GBRV-004)

The user asked for a compiler of our own: our region structure written in an intermediate language, compiled by a backend we control, eventually on the P4 itself. Section 3 had shown that the book's structure, not its backend, was the larger cost. Track B therefore kept *our* structure and changed one thing per stage, so that each stage answers one question:

```mermaid
flowchart TD
    R["recomp/discover.js + regions.js<br/>(the same blocks and groups as the gcc engine)"]
    M["hir/ours/module.js<br/>our region structure as Host IR"]
    O["book passes O2 + our clean-ups"]
    S0["Stage 0: toC → gcc (engine oursc)<br/>is the IR right, and as fast as our C?"]
    S1["Stage 1: the book's RV32 backend (engine ours)<br/>what does the backend cost on our structure?"]
    S2["Stage 2: chaining, entry routine, allocator option<br/>can a backend of our own beat gcc?"]
    S3["Stage 3: the same compiler under QuickJS on the P4 (engine p4)<br/>can the P4 compile for itself?"]
    R --> M --> O
    O --> S0
    O --> S1 --> S2 --> S3
    style S2 fill:#e2f5d6
    style S3 fill:#ffe9a8
```

### 6.1 Stage 0: our structure as Host IR, through gcc

The generator, `hir/ours/module.js`, writes exactly the regions `recomp/emit.js` writes (the same groups, entry indices, checks and exits) as a Host IR module. Instruction semantics come from the book's specializer applied to one instruction at a time (`specializeBlock(machine, code, pc, { maxInstrs: 1 })`), lowered by a fork of the book's `sem.js`. The guest registers are locals, which the first pass turns into SSA values, so across a region they are values the backend may keep in registers. A memory access whose address is known only at run time becomes the page-table lookup of `gb_read8`, written in Host IR:

```
  %pg = shru %a, 8 ;  %ix = shl %pg, 2 ;  %pe = add %g, %ix
  %p  = load.32 state %pe + OFF.rpage          ; the page pointer, 0 = slow path
  br (ne %p, 0), fast, slow !likely
fast:  %v1 = load.u8 ram (add %p, (and %a, 0xff)) ;  jump join(%v1)
slow:  %v2 = call gb_read_slow(%g, %a, %t)          ;  jump join(%v2)   ; a host function: our C runtime
```

Two details needed care. A constant read of 0x4000-0x7FFF may be folded to the ROM byte only in banked code; bank-0 code runs under any bank, so it is specialized with a copy of the machine whose switchable-bank reads are not static. And `gb_t`'s field offsets differ between x86 and RV32, so `hir/ours/gbt.js` asks each target's C compiler for every offset, and the AOT builds check them with `_Static_assert`s.

Stage 0 reproduced both 8,000-frame hash lists of all three games with lockstep clean. A new **opcode differential test** (`scripts/18-20`) runs every SM83 instruction, 1,151 operand and bank variants of 511 opcodes, through both `emit.js` and Stage 0 on 200 random states each, comparing registers, flags, memory and the time of every slow-path access: 0 variants differ.

Its cost was a lesson about types. Printed after O2, Stage 0's region code cost 16.7% more x86 instructions than our C (SML: 21,435 against 18,373 per frame) and 32-41% more RV32 text. In SML's five most-grown regions the `zext.b` instruction rose from 431 to 3,144; in one region, 760 of 856 sat on the exit block's byte stores of the guest registers. Host IR values are 32-bit, so a guest register joined over hundreds of exit edges is a `uint32_t` to gcc, which cannot prove its upper bits clear; our hand-shaped C declares `uint8_t A` and says so. Printing the registers as `uint8_t` and `uint16_t` locals brought SML to +2.4% of the total. The book's passes made no difference to gcc (SML, x86 instructions for the whole run: no passes 145,052,212, O1 144,980,694, O2 144,974,363). On the board, after Track A, `oursc` ran SML at **190.2 µs** per frame against gcc's 188.3 (+1.0%), with identical frames.

### 6.2 Stage 1: the book's backend on our structure

`hir/ours/asm.js` sends the same module through the book's instruction selection (our fork with symbolic addresses), its register allocator and its clean-up, and prints GNU assembler. The check before the board is strong: the whole emulator (runtime, tables and regions) is built as one bare-metal RV32IM program and run in the **book's RV32 interpreter**, which checks the calling convention at every call and every return (that `sp`, `ra` and `s0-s11` are as they were), and every frame's hash line is compared with the reference lists. All three games: 8,000 frames identical. The same interpreter counts executed instructions per function, which made it a host-side measure of the backend.

Without help the book's backend executed 22-30% more region instructions than gcc. Four clean-up passes over Host IR (`hir/ours/bits.js`: threading constant next-PC values past compare-only joins, folding chains of cycle additions, removing masks with a known-bits analysis, sinking slow-path values) brought that to +6.5% (SML), +10.4% (Metroid II) and +4.8% (SML2). Text remained 36-41% larger. On the board: **195.2 µs** per frame, 3.7% over gcc.

GBRV-003's model, run on this firmware's ELF, reproduced the gap (model +6.6 µs, board +6.9) and located all of it in the region code: 1,337 more instructions per frame, of which 1,138 are register saves and restores around slow-path calls. The book's allocator keeps a value that crosses a *rare* call in a caller-saved register and saves it around each such call, which is cheaper in executed instructions than a callee-saved register saved at every entry. But a region has a slow-path call at every memory access to an address not known to be in work RAM or HRAM, and the guest registers are live across the whole region, so they are saved and restored around hundreds of call sites: about 9 registers per slow call for `ours` against about 1.8 for gcc. That code rarely runs, but it sits between the hot blocks and enlarges what the 16 KB instruction cache and the L2 must hold (+37.5% text, +2.2 µs of instruction fetch in the model).

### 6.3 Stage 2: beating gcc

Stage 2 aimed where a backend of our own can do what gcc cannot be told to do: across functions. gcc compiles one region at a time and must follow the C calling convention between them, so every region exit returns to the dispatcher. A census of transitions (`scripts/38-39`, gcc engine on the host with a probe at every exit, hash lists unchanged) counted what happens between one region's return and the next call, per frame:

| | SML | Metroid II | SML2 |
|---|---:|---:|---:|
| region calls | 56.7 | 72.7 | 94.3 |
| returns followed at once by the next region call | 51.1 (90%) | 70.7 (97%) | 91.9 (97.5%) |
| of those, to a PC known when compiling / known only at run time | 72% / 28% | 75% / 25% | 83% / 17% |
| blocks per region call | 7.2 | 7.1 | 6.8 |

Almost every round trip could be skipped, and the run-time targets (`RET`, `JP HL`) were predictable: a one-entry cache per exit site would have hit 91-99% of them. In the model the dispatcher cost 21.2 µs per SML frame, about 136 cycles per round trip. Three techniques were built:

**T2, chaining to known successors.** When a block's successor lies in *another* region, the generator knows that region's function and the block's entry index, and the exit becomes a tail call. The argument of section 2.4 does not depend on where the target lives, so the horizon test is the only check needed:

```
exit to known successor t (region R', entry e', maxcyc m'):
    if BEFORE(horizon, cyc + m'): goto out            # the dispatcher would refuse it too
    g->resync = 0                                       # what the dispatcher does after every region
    goto exit(R', e')
exit(fn, x):                                          # every way out of a region goes through it
    store the registers the region writes, cyc; stats.region_blocks += nb
    return fn(g, x)                                     # printed as a tail call: jr, no frame kept
```

The book's IR and allocator have no tail call. After allocation the pattern is a call followed only by restores of `ra`, callee-saved registers and `sp`, then a return; `tailCalls()` in `hir/ours/asm.js` turns it into a jump and throws on anything else.

**T3, run-time targets through the dispatcher's own cache.** `RET`, `RETI` and `JP HL` leave through a helper that looks the PC up in the dispatcher's 4,096-entry lookup cache, with the same key and the same checks; a hit is exactly `lookup()`'s answer, a miss returns to the dispatcher, which fills the cache.

**T4a, one entry routine per dispatcher call.** Once regions chain, a region is almost never returned *to*; it is entered by a jump and left by a jump. Yet each still saved the callee-saved registers it used, about 8-9 per region entered in SML, for a caller that does not need them. Only the C dispatcher does. So regions stop saving them, and the dispatcher's call goes through one routine that saves `ra` and `s0-s11` once:

```
gbrv_<tag>_r<i>:        auipc t1, 0 ; far jump to gbrv_<tag>_enter        (12 bytes, what the tables point to)
gbrv_<tag>_r<i>_body:   the region, its saves removed; chained exits jump here
gbrv_<tag>_enter:       save ra, s0-s11 (64-byte frame); jump to t1 + 12
gbrv_<tag>_chain_ret:   a0 = npc; restore ra, s0-s11; ret                  every chain ends here
```

From the C side the dispatcher makes one call and gets one return with everything intact, which the book's interpreter checks at every call and return; inside there are only jumps and the slow-path calls, whose C callees keep the convention. That is why the helpers had to move from C to assembler: a C helper's `return npc` would have returned straight to the dispatcher with the `s` registers clobbered.

With T4a, callee-saved registers cost a region nothing, which changed the allocator's trade-off. The option `shrinkWrap: false` stops it treating rare calls as a reason to keep values in caller-saved registers, so values that cross slow calls move into `s` registers without spills. SML's region code then executed 15,251 instructions per frame against gcc's 15,805, where Stage 1 had executed 6.5% more.

Every variant passed a gate before any prediction (`scripts/31-stage2-gate.sh`: Stage 0 of the same module on the host with lockstep, then Stage 1 in the book's RV32 interpreter, all three games). The gate caught a real bug: with `--chain`, Metroid II failed `IR.verify` with `br uses %3182 before its definition`. Bisecting the clean-up passes isolated edge threading, which had redirected an edge so that a join block lost its last predecessor; an unreachable block that uses values from other blocks has no dominator. Chaining exposed it because joins now pass the registers on. `threadEdges` now removes unreachable blocks after each round.

Then the model predicted each variant from its firmware ELF, and the predictions were written into the guide and the diary *before* the board ran. Two techniques the model said to drop were dropped: callee-saved registers for every value that crosses a call (`callSaves: false`, −23% text but +4.2 µs in the model, because more values compete for 12 registers and spill) and far calls through `t1` (+0.5 µs). Prediction against measurement, µs per frame:

| Difference | Model | Board |
|---|---:|---:|
| SML, chaining alone against gcc | −8.3 | −7.1 |
| SML, Stage 2 against gcc | −14.6 | −15.1 |
| Metroid II, Stage 2 against gcc | −17.9 | −18.0 |
| SML2, Stage 2 against gcc | −23.1 | −18.1 |

The differences held within 1.2 µs on SML and 0.1 µs on Metroid II; SML2's run used heap addresses from an older firmware and overestimated by 5 µs. The model's absolute times were 8-9% under the board, because the sound unit (section 7) had been merged in the meantime and its code was new to the calibration.

The result on the chip (`scripts/32-board-bench.py`, two runs each, which differ by at most 0.6 µs; every engine's 8,000-frame hash list equal to the host's):

| Firmware | Sound | Game | `gcc` | `ours` (Stage 2) | |
|---|---|---|---:|---:|---:|
| SML only | off | SML | 202.6 | **187.9** | −7.3% |
| SML only | on | SML | 280.2 | **265.1** | −5.4% |
| three games | off | Metroid II | 227.8 | **210.2** | −7.7% |
| three games | off | SML2 | 270.6 | **252.1** | −6.8% |
| three games | on | Metroid II | 286.1 | **268.1** | −6.3% |
| three games | on | SML2 | 390.0 | **371.9** | −4.6% |

The comparison is within one firmware, because the sound unit runs in every engine and raised gcc's own SML time from 188.3 to 202.6 µs with sound off. Where the gain comes from, in RV32 instructions per frame measured in the book's interpreter over 8,000 frames:

| Game | `gcc`: regions + dispatcher | Stage 2: regions + helpers + dispatcher | |
|---|---:|---:|---:|
| SML | 15,805 + 4,530 = 20,335 | 15,251 + 818 + 879 = **16,948** | −16.7% |
| Metroid II | 18,255 + 5,424 = 23,679 | 17,943 + 803 + 559 = **19,305** | −18.5% |
| SML2 | 29,151 + 9,531 = 38,682 | 27,706 + 855 + 339 = **28,900** | −25.3% |

Chaining took the dispatcher from 4,530 to under 900 instructions per SML frame and dispatcher-level region calls from 56.7 to 5.7 per frame. Region text is still 22-29% larger than gcc's (SML 446,760 against 364,742 bytes), which the instruction savings outweigh. The three-game firmware holds gcc and Stage 2 code for all three games in 7.1 MB of the 8 MB application partition. Not built: guest registers pinned in host registers across regions (T4b), which needs a fork of the book's allocator and is worth at most about 7 µs per SML frame by the model.

### 6.4 Stage 3: the compiler on the P4 under QuickJS

Stage 3 moves the `ours` compiler onto the chip. It was asked for "for the sake of it": a research result, not a speed-up, since the code it produces is the code `ours` already runs. It answers four questions: can the P4 execute code it generated, how fast is the compiler there, does a game with device-compiled regions give exactly the reference frames, and what does compiling cost while playing?

**What runs where.** The whole-ROM half of the pipeline (discovery, blocks, grouping) needed 137 MB of QuickJS heap for SML on the host; the P4 has 32 MB of PSRAM. So the host writes **records**, 19 KB of JSON for all of SML listing each region's blocks as `[bank, pc, instruction count]` and no ROM bytes, and the device does the rest per region: decode the instructions from its own ROM copy, build the Host IR, run O2 and the clean-ups, allocate, and encode.

```
 HOST, once per game                      P4: p4c task (core 0, priority 2), QuickJS, heap in PSRAM
 profiles → discover → blocks → groups    for k in order (most-missed first, then heat order):
          → regions.json (records)  ───►    decode → regionsModule → O2 → clean-ups → allocate
 hir/p4/bundle.js → p4c.js (716 KB) ───►    encodeModule at the address the code cache gives
                                            P4.place(A, bytes)       write, write back, invalidate
                                            P4.install(k, A, blocks) queue for the emulator
                                         emu task (core 1), between frames:
                                            insert the blocks into program "p4"'s RAM tables; clear the lookup cache
```

QuickJS is the version the PicoCalc's original firmware, ds-js-os, already runs on this chip, vendored as an ESP-IDF component and built only with `-D GBRV_P4JIT=1`. The compiler's CommonJS modules, the book's passes and backend included, become one plain script (22 modules); a 30-line `path` and a few shims replace the Node APIs on the per-region path, and `P4.layout()` gives the compiler `gb_t`'s offsets as this firmware laid them out.

**Executable memory.** Our firmware executes from PSRAM with memory protection on, and ESP-IDF programs the RISC-V PMP with every entry locked, so the rules bind machine mode too: the firmware's text is executable but not writable, and both heaps are writable but not executable. A jump into a `malloc`'d buffer would end in an instruction access fault. The solution rests on two facts: an M-mode access that matches *no* PMP entry succeeds, and the P4's PSRAM window is 64 MB of which only 32 MB are mapped at boot, with the last PMP entry ending at the heap. So `firmware/main/p4jit.c` takes a 64 KB-aligned block from the PSRAM heap, maps the same physical pages a second time with `esp_mmu_map`, and writes and executes through that alias, which lands at `0x4a000000`, above every PMP entry. The first board test (`xmem`) wrote `addi a0, a0, 1; ret` there and got 42 for 41, called back into the firmware from generated code, and rewrote code in place. One correction to the design: `esp_mmu_map` refuses execute permission together with write ("invalid caps"); the alias is mapped as data and executes anyway, because the PMP decides. Code written by core 0 and fetched by core 1 must be written back from the data cache and invalidated in both cores' instruction caches with `esp_cache_msync`, in 64-byte granules, so the code cache allocates in 64-byte units.

**Encoding.** The P4 has no assembler, so `hir/p4/encode.js` is a small assembler and linker for exactly what our backend emits: instruction sizes, branch relaxation to a fixed point, jump tables after the code, and calls into `gb_read_slow` and `gb_write_slow` computed at the final address. It is checked byte for byte against GNU `as` plus `ld --no-relax` on all 265 SML regions, and the per-region path gives identical bytes under Node and under host QuickJS. It does not yet emit compressed (RVC) instructions.

**Speed of the compiler.** QuickJS on the P4 runs 31-48 times slower than QuickJS on the development host; loading the bundle takes 2.4-2.6 s. Region 0 (32 blocks, 94 SM83 instructions) compiles in 53 s: 0.6 s to build the module, 25.8 s of O2, 11.3 s of clean-ups, 15.0 s of allocation and 0.6 s of encoding, with an 11.4 MB heap peak; `fold` and `gvn` are 76% of O2. The chip's bytes for region 0 have the same CRC as Node's at the same address. Moving QuickJS's hottest functions into internal RAM changed nothing (53.4 s), and garbage collection took 0.5 s of the 52.6: the time goes to the compiler's objects and maps in PSRAM. Regions 0-19, 79% of the training heat, compile in 12.3 minutes; the whole game would take about 65 minutes, which was not run.

**Speed of the code.** Like for like, with `p4 base ours` giving every block the chip has not compiled its AOT `ours` entry (SML, CPU only, firmware with sound):

| | µs/frame | compiled share |
|---|---:|---:|
| regions 0-9 from the chip, the rest `ours` | 295.9 | 0.95 |
| regions 0-19 from the chip, the rest `ours` | 298.4 | 0.95 |
| `ours` | 290.3-290.4 | 0.95 |
| `gcc` | 286.5 | 0.95 |

The chip's code costs +1.9% with regions 0-9 (55% of the cycles) and +2.8% with regions 0-19 (72%). The executed instruction counts are nearly equal (+0.13% and +0.15%), but L1 instruction-cache misses are 5.7% and 8.0% higher: without RVC the device code is about 1.6 times larger (771 KB against 486 KB for all of SML). The same lesson as section 2.7, at a smaller scale.

**Exact frames.** Every configuration ended at the reference hash: region 0 from the chip with everything else interpreted, regions 0-9 with the rest interpreted or from `ours`, regions 10-19 replacing `ours` entries while the game ran, and a background mode that compiles what the dispatcher misses first while the game plays paced at 59.7 frames per second. In five background runs, two had a region installed mid-run; all had 0 differing frames. Installing only between frames, in the emulator's own task, needs no lock on the dispatcher's hot path. Compiling on core 0 slows the emulator on core 1 by 9.5%. Regions 0-19 came out as the same 194,272 bytes in two sessions: the compiler is deterministic on the chip. The board found three bugs, all fixed: the wrong `esp_mmu_map` capabilities, a compiler-task stack taken at boot that left the LCD without DMA buffers (a boot loop), and a status command that hung the console after a stop.

The key points of this section:

- Keeping our structure and changing one thing per stage made every gap attributable: Stage 0 measured the IR (+1.0%), Stage 1 the backend (+3.7%), Stage 2 what a backend of our own can do that gcc cannot (−4.6 to −7.7%).
- The book's backend lost to gcc mostly through one register-allocation heuristic, saving values around rare calls instead of keeping them in callee-saved registers. On our regions it added 1,138 executed instructions per frame and 37.5% more text. Once the contract between regions changed (T4a), the same allocator with one option changed executed fewer region instructions than gcc.
- A calibrated model, used to choose between variants and to reject two of them before the board, predicted the board's differences within about 1 µs where its inputs were current.
- The P4 can compile for itself with memory protection on, through an MMU alias above the PMP's reach, and the result is bit-identical in frames; compile time (53 s for a hot region) and missing RVC are what remain.

## 7. Sound (GBRV-005)

### 7.1 The sound unit and why it is cheap to attach

Part 1's runtime stored every write to the sound registers (0xFF10-0xFF3F) in a byte array, returned them on reads with the right read masks, and made no sound. Version 4 of the book added Chapter 14, a complete model of the DMG's audio processing unit (APU) in JavaScript (`lib/gb/apu.js`) and the same unit in C for RV32 (`lib/apu/apu.c`).

The APU has four channels: two pulse channels (the first with a frequency sweep), a wave channel that plays 32 4-bit samples from wave RAM, and a noise channel driven by a 15-bit linear-feedback shift register. A **frame sequencer**, clocked 512 times a second by bit 4 of the timer's DIV register, steps length counters at 256 Hz, the sweep at 128 Hz and volume envelopes at 64 Hz. Each channel's output passes through a DAC modelled as `2d − 15`; the mixer sums the channels routed to each side and scales by the master volume, so a stereo sample is two integers in −480..480. NR52 (0xFF26) switches the unit on and off, and its low four bits, which say which channels are playing, are the only state the unit changes by itself that the CPU can read.

The unit requests **no interrupt**. That fact makes it cheap (book §14.2). The PPU and the timer can raise interrupts, so the dispatcher must stop compiled code before their next event. The sound unit never enters the horizon. It is brought up to date only when the program writes a sound register or DIV, when it reads NR52, and at the end of each frame, to make that frame's samples. The book verifies this by running a second machine whose unit is brought up to date after every CPU step; both make the same 330,467 samples of its test tune. Samples are taken at T = 128k exactly, 32,768 stereo samples a second, so they are a pure function of the program's writes and their times.

The book's C unit reaches its speed in four stages (`APU_STAGE`), each checked against the first:

| Stage | Idea | RV32 instructions per sample (the book's tune) |
|---|---|---|
| 1, reference | the JavaScript loop line for line: find the earliest event, do it, repeat | 227.23 |
| 2, spans | between two writes or sequencer steps only the channels' timers act; one loop per span, levels precomputed | 61.04 |
| 3, runs | the sum changes only where one channel's output changes; store a run of equal samples at once | 36.71 |
| 4, noise by linearity | the LFSR's next outputs are its own low bits; k clocks are two table lookups | 24.42 |

### 7.2 Joining our runtime

Page 0xFF is never mapped in our page tables, so every access to 0xFF00-0xFFFF from every engine (the interpreter, gcc regions, `ours`, `oursc`, the book's images through the glue) ends in `io_read`/`io_write` with the exact T-cycle of the access. The unit therefore joins in **one place**, and every engine gets it without change.

The book's compiled machine does not call the unit at a write; it appends `(M-cycle, value, address)` to a log in the image and replays the log at the end of the frame, because in its setting the image runs under an interpreter and a host call per write is expensive. Our runtime is C linked into one binary, where a sound write is already a function call (`gb_write_slow` → `io_write`). We chose **direct calls** (GBRV-005 design doc §4.2): each write first brings the unit up to its T, then applies the write. The total work is the same either way, because the samples between two writes are made exactly once.

The unit's state, sample buffer included, lives inside `gb_t`, not in globals as in the book's C. The reason is lockstep: `host/main.c --lockstep` copies the whole `gb_t` before each compiled block and runs the interpreter on the copy. A unit with global state would see the copy's writes too.

### 7.3 What the CPU sees

A real sound unit changes what a game can read in two ways: NR52's channel bits (power-up now reads 0xF1, not 0xF0, because the boot ROM's beep leaves channel 1 on), and power-off, which clears the registers and ignores writes. If any game depended on either, its frames would change in every engine, and the reference hash lists would have to be regenerated by the interpreter. A measurement over 8,000 frames of the standard input predicted they would not: SML, Metroid II and SML2 make 0.8, 1.3 and 2.3 sound writes per frame, none writes DIV, none reads NR52, and Metroid II's 214 reads of NR51 return what it wrote while the unit was on. The gate confirmed it. All six reference lists, made before the unit existed, still match, with sound on and with sound off.

### 7.4 Sample-exact checks

The verification compared samples, not impressions (design doc §9, §13.1-13.2):

| Check | What is compared | Result |
|---|---|---|
| V1: the fork against the book's JavaScript unit | every access the book's full machine makes on our three ROMs, replayed into our C fork | 10,000 frames per game, 5.5-5.6 million samples per game (SML 5,505,462; Metroid II 5,496,186; SML2 5,567,952): identical, for all four stages and with time rebased every 2^20 T-cycles |
| V2: our runtime feeds the unit correctly | our runtime's access stream, replayed into the book's JavaScript unit | 8,000 frames per game, about 4.39 million samples each: identical |
| V6: every engine makes the same samples | per-frame sample hashes over 8,000 frames: gcc regions and `oursc` against the interpreter (three games), `bookc` on the host (SML) | identical |
| V7: board equals host | frame hashes and a chained hash of every sample, every 50th frame of 3,000 | identical for all three games, 1.64 million samples each |

V1 also found one robustness change: a time behind the unit's own clock is now treated as "now" (`unit_time`).

### 7.5 Output on the PicoCalc

The P4 has no DAC. The PicoCalc's mainboard expects a digital pulse stream on two pins (the Pico's GP26 and GP27, which the P4 adapter routes to GPIO23 and GPIO22), filters it through a buffer and an RC low-pass of about 7.2 kHz, and drives a headphone jack and two class-D amplifiers with speakers. The keyboard's microcontroller owns the amplifiers' enable and the headphone detection. Any 1-bit modulation fast enough for that filter works.

The firmware (`firmware/main/sound.c`) uses **I2S0 in PDM transmit mode, two-line DAC configuration**: DMA feeds 16-bit stereo PCM, and the I2S block upsamples, high-pass filters and sigma-delta modulates it in hardware, left on GPIO23 and right on GPIO22, with no clock pin and no CPU work per sample. Two details of the clock needed care. ESP-IDF's PDM driver computes an integer divider, so the upsampling ratio must divide exactly (`up_sample_fp = 960`, `up_sample_fs = 480`; the default `fs` would have played the stream at about 22.3 kHz). And the 40 MHz crystal is too slow for a 4,194,304 Hz PDM bit clock, so the audio PLL is the source, at 109,051,904 Hz.

Two clocks that drift against each other would force dropping or interpolating samples. The firmware avoids that: **with sound on, the audio DMA paces the emulator.** After each frame the emulation task hands the frame's samples to `i2s_channel_write`, which blocks only while the six DMA buffers of 256 samples (47 ms) are full. The game then runs at exactly the audio rate, 32,768 / 548.625 = 59.73 frames per second, the DMG's own rate, and every sample is played once.

```
 core 1: emu task                         DMA (no CPU)                       pins
 gb_run_frame()                            6 descriptors x 256 samples        PDM 4.19 MHz
 take the frame's ~549 samples, scale ───► = 1,536 samples = 47 ms   ───►    GPIO23 left
 i2s_channel_write (blocks while full)                                       GPIO22 right
 offer the frame to the LCD task
```

On the board the driver reported `played_hz` 32,768.0 over 10 s and 20 s windows, 0 underruns and 0 dropped samples in 20 s of play, and the game at 59.73 frames per second with core 1 3.9% loaded. The analog half of the path cannot be observed from the console, so the last check was a person: the user listened to the games on the PicoCalc and confirmed that the sound works.

### 7.6 Cost

Board, 3,000 unpaced frames, µs per frame, sound off → on, frames identical in every pair:

| Game | CPU only, compiled | CPU only, interpreted | share of a 16.74 ms frame |
|---|---|---|---|
| Metroid II | 227.5 → 286.0 | 853.1 → 912.4 | +0.35% |
| SML | 202.4 → 280.3 | 644.3 → 724.0 | +0.47% |
| SML2 | 270.2 → 389.1 | 1,071.8 → 1,192.3 | +0.72% |

Sound costs **58-121 µs** per frame regardless of engine and renderer. Our games cost more than the book's tune (13,544 RV32 instructions a frame there) because their noise channel often runs with a period shorter than a sample, which stage 4 handles a sample at a time. The main diary records sound's cost with output on (SML, gcc: 202.6 → 280.2 µs) as the largest single item left in a compiled frame, which is why it appears in the next steps.

The key points of this section:

- A device that raises no interrupt can be brought up to date lazily, at its accesses and at the frame's end, without touching the horizon or the compiled code.
- Joining it at the one place every engine's IO accesses meet gave every engine sound with no change to any compiler.
- Sample-exact comparisons (fork against the book's unit, runtime against the book's unit, engine against engine, board against host) made "it sounds right" the last check rather than the only one.
- Pacing the emulator by the audio clock removes resampling and drift by construction.

## 8. The verification discipline

### 8.1 The instruments

Every change in this report was accepted only after a fixed set of checks, most of them inherited from part 1 and extended as new engines appeared:

| Instrument | What it compares | Where it is used |
|---|---|---|
| `make cpu-test` | part 1's oracle test: test vectors generated from the book's executable SM83 specification, including the T-cycle of each memory access, run through the runtime's CPU | every change |
| opcode differential test (`scripts/18-20`) | 1,151 opcode and bank variants on 200 random states, `emit.js` against the Host IR generator | Track B |
| lockstep (`--lockstep`) | each compiled call against the interpreter run for as many cycles on a copy of `gb_t` | every change to compiled code |
| equivalence | 8,000 frames, compiled against interpreted, frame hash and cycle count | every change |
| reference hash lists (`scripts/19-hash-lists.sh`) | 8,000 frames × 3 games × 2 modes against lists saved *before* the change | device changes, Track A, sound |
| board hash lists (`scripts/24-board-hash-list.py`) | every frame on the chip against the host's list | every engine on the board |
| book's RV32 interpreter | whole emulator, frame hashes, plus calling-convention checks at every call and return | Phase B, Stages 1-2 |
| byte identity | printed assembler against the book's image; the P4 encoder against GNU `as` + `ld`; chip-compiled bytes against Node's | Phase B, Stage 3 |
| sample hashes | per frame and chained over all samples, engine against engine and board against host | sound |
| the cycle model's guest clock | the modelled ELF's guest clock (and frame hash) after every frame | GBRV-003, Stage 2 predictions |
| statistics and counters | `interp_insns`, `region_blocks`, temporary counters, `minstret` | performance changes |

The reference hash lists deserve a note. The equivalence check compares compiled and interpreted runs of the *same* runtime, so it cannot catch a bug in a device, which both engines share. Lists saved before a change and compared after it can: they are the machine's behaviour before the change, recorded.

### 8.2 What the checks caught

| Error | Caught by | Section |
|---|---|---|
| gcc stopped inlining the bus helpers into large regions | host timing, then counting calls in the assembly | 2.5 |
| regions slower than the interpreter when executed from flash | board benchmark | 2.7 |
| the book's `quiet` option made SML slower | host instruction counts | 2.8 |
| two 127-byte copies per slice running byte by byte | the model's instruction count against the chip's `minstret` | 4.4 |
| a leftover `ROMX` bit pushed banked code into the interpreter | interpreter statistics | 5.3 |
| the OAM DMA fast path never fired | a temporary counter | 5.3 |
| the inline fast path made the interpreter 5% dearer | an interpreter-only measurement by the Stage 0 author | 5.3 |
| a block ending on a write skipped the resync test | a scan written by the second implementation | 5.4 |
| edge threading left a block without a dominator | `IR.verify` in the Stage 2 gate, Metroid II only | 6.3 |
| wrong `esp_mmu_map` capabilities; a compiler stack that starved the LCD (boot loop) | the board | 6.4 |
| a time behind the sound unit's clock | V1, the fork against the book's unit | 7.4 |

Not every board failure was the code under test. When the book's image was first linked into the firmware, the board boot-looped about a second after each start; commands answered in that window made it look like the book engine crashing. The cause was internal RAM: the LCD's 32 KB DMA bounce buffers no longer fitted next to the image's state, the 256 KB L2 and the triple buffer (GBRV-002 diary Step 7).

### 8.3 What no check can catch

The checks compare our engines with each other, with the host, and with the book. They cannot catch an error that all sides share. Part 1's correction is the example: the games ran at half speed for a day because the host and the board shared the same frame loop. Two cases remain open in this part. The timing convention of section 2.8 differs between the book and our runtime by one M-cycle, and only comparison with the hardware or an accurate emulator can say which is right. And performance bugs pass every correctness check by definition, as sections 5.3 and 4.4 showed; only counters, statistics and measurements find them.

## 9. What it means

### 9.1 The arc in one table

Super Mario Land, CPU only, µs per Game Boy frame on the board, through this part. Each row is a different firmware generation; differences across rows mix several changes, so the sections above compare within one firmware wherever a claim depends on it.

| Point | `gcc` engine | Other engines in the same firmware | Section |
|---|---:|---|---|
| part 1, corrected: one block per function, flash, 128 KB L2 | 419.6 | interp 698.0 | 1.2 |
| regions of 32, PSRAM XIP, 256 KB L2 | 275.4 | interp 674.2 | 2.7 |
| device fast paths | 203.7 | | 2.8 |
| Phase B firmware | 207.2 | bookc 335.0, book 414.6, interp 611.3 | 3.3 |
| GBRV-003 V0 re-measurement | 208.1 | bookc 337.6, book 416.0 | 4.3 |
| aligned HRAM | 208.2 | bookc 291.1, book 371.1 | 4.4 |
| Track A | 188.3 | oursc 190.2, ours (Stage 1) 195.2 | 5.5, 6.2 |
| with the sound unit, sound off | 202.6 | ours (Stage 2) **187.9** | 6.3 |
| with the sound unit, sound on | 280.2 | ours (Stage 2) 265.1 | 6.3 |

From part 1's 419.6 µs to Stage 2's 187.9 µs (sound off), the CPU work of a Super Mario Land frame fell by more than half, and the whole frame, with drawing and sound, uses a few percent of one core.

### 9.2 Lessons

**A cost model must price what the target charges for.** The book's count is exact, repeatable and attributable, and for its small workloads it is a good proxy. On the P4 with megabytes of generated code it missed the two largest effects of this part: where the code is fetched from (a factor of 2-5) and code size (Track A gained more on the chip than on the host, Stage 1 lost to gcc mostly through text it rarely executed). A calibrated cycle model kept the count's virtues and priced those effects; it was accurate to a few percent where L2 misses are cheap, and its *differences* between variants held within about 1 µs where its inputs were current. Its limits are as instructive: it is 8-29% optimistic when the L2 is under pressure, and the reason is still not modelled.

**Structure before backend.** Section 3 measured the book's program structure at 127.8 µs per frame and its backend at 79.6 µs. Section 6 kept our structure and changed one thing per stage: through gcc it cost +1.0%, through the book's backend +3.7%, and with changes only a backend of our own could make (chaining, the entry routine, a calling contract that spans regions) −4.6 to −7.7%. The book's backend was never the obstacle. The obstacle was what it was given to compile, and the contract between the functions it compiled.

**Measure on the target, and count what you think happens.** The regions that were slower on flash, the misaligned copy, the leftover bit and the fast path that never fired all passed the correctness checks, and the host's instruction counts either missed them or showed a small change with no explanation. Each was found by a measurement on the board, a statistic or a counter in the code. Committing predictions before measuring made the model's claims testable, and they held where the model claimed accuracy.

**Independent implementations are a review.** Stage 0 was built to measure an IR; on the way it found a latent bug in the C emitter's resync logic that no recorded input triggered. The book's interpreter, used as a second machine with calling-convention checks, made Stage 2's custom convention safe to build.

### 9.3 Where the project follows the book and where it departs

| Book | Used as written | Adapted or departed |
|---|---|---|
| §P.5, the cost unit | the book's RV32 interpreter counts instructions per function in Stages 1-2 | decisions about the chip use calibrated cycles (GBRV-003) |
| Chapters 9-11, Host IR, passes, RV32 backend | O2, selection, allocation and clean-up in `book`, `bookc` and `ours` | selection forked for symbolic addresses; our structure as the input; four clean-up passes; tail calls, the entry routine and `shrinkWrap: false`; an encoder for the P4 |
| §13.1-13.2, training and regions | `groupsOf` unchanged, cap 32 | flow from the transferring instruction, interrupts excluded; regions emitted as C first |
| §13.4, device options | whole-line PPU steps, DMA as one copy | cartridge-mapping and cartridge-RAM DMA added; `quiet` alone made SML slower; our change points apply one M-cycle earlier |
| §13.6, code in HRAM and hottest groups | | the one HRAM routine is recognised and run as one step (A3) instead of compiled with a byte check; hot/cold separation is open (A4 part 2) |
| Chapter 14, sound | the C unit, stage 4, forked | direct calls instead of a write log; state in `gb_t`; PDM output paced by the audio clock |

### 9.4 Next steps

Three new tickets were opened as this report was written, in the same repository; their design documents were still being written when this note was committed:

- **GBRV-006, a self-contained compiler** (`ttmp/2026/12/04/GBRV-006--.../design-doc/01-design.md`). One compiler that needs no outside assembler or linker on the host or the P4, with no loss of speed: an encoder with compressed instructions and relaxation, byte-identical to `as` and `ld`; Stage 2's rewrites as a pass over machine functions, with the chaining helpers in the firmware; a code-image format whose header carries an ABI hash, the ROM's CRC and a compiler hash, loaded by the firmware and refused when stale or corrupt; images on the SD card, written whole by the host and incrementally by the chip; and on the P4, whole-ROM analysis in under 8 MB of heap, profiling while playing, a quick and a full compilation tier, incremental linking of chained regions, and a lockstep self-check before a region is installed. The user has decided that `ours` becomes the firmware's default engine and that chip-compiled code is kept on the SD card.
- **GBRV-007, the smaller leftovers** (`ttmp/2026/12/04/GBRV-007--.../design-doc/01-design.md`). Eleven independent items, each with evidence, a plan, an acceptance test and an estimate: `ours` as the default engine; save games for Metroid II and SML2 on the SD card; the cache experiments (A4 part 2 and A6, measured first through L2 instruction misses); guest registers pinned across regions (T4b, up to about 7 µs per SML frame, needs a fork of the book's allocator); the interpreter's 1-2% slowdown after Track A; cost model `p4-v2` (the sound unit's code, a set-conflict L2 kernel, core 0's traffic, the never-run validations V4-V7); the DMG's HALT bug, which the runtime does not implement; feeding the board's dispatcher misses back into the profiles; entries at interrupt returns; the PPU timing convention of section 2.8, to be settled with public timing test ROMs and the user's decision; and housekeeping.
- **GBRV-008, the cost of sound** (`ttmp/2026/12/04/GBRV-008--.../`). Why sound costs 58-121 µs per frame on the emulation core when the book counts about 13,500 instructions (about 40 µs), and the candidate remedies: attribution first, then synthesis on core 0 from a write log (the book's §14.6 design, which section 7.2 set aside), batching at the frame's end, a muted fast path, the unit in internal RAM and a cheaper output path.

Two items from GBRV-004 are not in these lists by name: RVC in the device encoder (2-3% per frame; part of GBRV-006's encoder) and compiling a whole game on the chip, 65 minutes today with `fold` and `gvn` at 76% of O2 (GBRV-006's tiers), together with running Metroid II and SML2 under `p4` on the board.

## 10. Sources

All paths are relative to the repository, `/home/manuel/code/wesen/2026-12-04--gb-riscv32`.

- GBRV-002: `ttmp/2026/12/04/GBRV-002--.../design-doc/01-intern-guide-region-compilation-device-fast-paths-and-direct-rv32-emission.md` (§4-§10); main diary `log/03-diary.md` (Steps 2-9); Phase B diary `log/02-diary-hir-backend-survey.md`; surveys `reference/01-...` (direct RV32 emission) and `reference/02-...` (device fast paths).
- GBRV-003: `ttmp/2026/12/04/GBRV-003--.../design-doc/01-design-a-calibrated-p4-cycle-model-for-rv32-code-intern-guide.md` (§4-§7, §13); `log/01-diary-cost-model.md`; `various/validation-table.txt`; code in `costmodel/`.
- GBRV-004: `ttmp/2026/12/04/GBRV-004--.../design-doc/01-intern-guide-faster-c-regions-our-regions-as-host-ir-and-a-compiler-on-the-p4.md` (§5, §6, §7, §13), `design-doc/02-stage-2-intern-guide-our-backend-s-remaining-costs-and-how-to-remove-them.md` (§3-§9), `design-doc/03-intern-guide-stage-3-our-compiler-on-the-p4-under-quickjs.md` (§3-§10, §15); diaries `log/01-diary.md` (Track A, merges, board), `log/02-diary-design.md` (Stages 0-2), `log/03-diary-quickjs-feasibility.md`, `log/04-diary-p4-compiler.md` (Stage 3), `log/04-diary-stage2-transitions.md`, `log/05-diary-stage2-costmodel.md`; board logs in `various/` (`track-a-*.txt`, `board-bench-*.txt`, `stage2-board-bench*.txt`, `stage2-transitions.md`, `stage2-model-baseline.md`).
- GBRV-005: `ttmp/2026/12/04/GBRV-005--.../design-doc/01-intern-guide-the-book-s-sound-unit-in-our-runtime-and-on-the-picocalc-s-speakers.md` (§3-§9, §13); `log/01-diary.md`, `log/02-diary-sound.md`.
- Next steps (in progress at the time of writing): `ttmp/2026/12/04/GBRV-006--.../design-doc/01-design.md`, `ttmp/2026/12/04/GBRV-007--.../design-doc/01-design.md`, `ttmp/2026/12/04/GBRV-008--.../design-doc/01-design.md`.
- The book: `imports/one-machine-many-targets/book/chapters/00-preface.md` (§P.5), `11-backend.md`, `13-machine.md` (§13.2, §13.4, §13.6), `14-sound.md` (§14.2, §14.6).
- Code: `recomp/regions.js`, `recomp/emit.js`, `runtime/gb.h`, `runtime/gb_run.c`, `runtime/gb_core.c`, `runtime/gb_interp.c`, `runtime/gb_apu.c`, `hir/gbx.c`, `hir/ours/`, `hir/p4/`, `firmware/main/p4jit.c`, `firmware/main/sound.c`, `firmware/sdkconfig.defaults`.
- The first report: [[PROJECT REPORT - GBRV - Three Game Boy Games Recompiled to RV32 on the PicoCalc ESP32-P4 - One Instruction Table, an Event Horizon and Bit-Identical Frames - A Technical Deep Dive|GBRV, part 1]].
