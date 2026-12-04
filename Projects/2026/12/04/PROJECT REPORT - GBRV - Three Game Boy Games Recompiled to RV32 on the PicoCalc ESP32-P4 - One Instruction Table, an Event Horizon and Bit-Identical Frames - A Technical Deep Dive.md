---
title: "GBRV: three Game Boy games recompiled to RV32 on the PicoCalc ESP32-P4 — one instruction table, an event horizon and bit-identical frames"
aliases:
  - GBRV, report 1
  - Game Boy to RV32 recompiler on the ESP32-P4 (GBRV-001)
  - Metroid II and Super Mario Land on the PicoCalc
tags: [project, gameboy, riscv, esp32-p4, recompilation, emulation, embedded]
type: project
status: active
created: 2026-12-04
repo: /home/manuel/code/wesen/2026-12-04--gb-riscv32
ticket: GBRV-001
base_revision: 6552b83
code_revisions: [5271ac5, 96e92cc, 2b13b8a, fdab5dc]
diary_revision: baf44c6
board: PicoCalc with an ESP32-P4 (rev v1.3), ESP-IDF v5.4.2
---

# GBRV: three Game Boy games recompiled to RV32 on the PicoCalc ESP32-P4

GBRV takes the ROMs of three commercial Game Boy games, *Super Mario Land*, *Metroid II: Return of Samus* and *Super Mario Land 2: 6 Golden Coins*, and turns the code in them into RV32 machine code that plays the games on a PicoCalc handheld built around an Espressif ESP32-P4. The Game Boy's CPU, the SM83, is an 8-bit processor related to the Z80; the P4 has two 32-bit RISC-V cores at 360 MHz. The project statically recompiles each game: a Node.js program reads the ROM, finds the code in it, and writes one C function per basic block of SM83 code; the ESP-IDF toolchain's `riscv32-esp-elf-gcc` compiles those functions into the firmware. An interpreter, generated from the same description of the instruction set as the compiled blocks, runs whatever the recompiler did not find. The board is connected to the development machine by a USB serial cable, over which it is flashed, tested and measured.

This report covers the first day of the project, ticket GBRV-001, from the import of the book workspace (`6552b83`) to the firmware running on the board (`fdab5dc`) and the first measurements of where the time goes. Section 1 states the problem and why these games make it hard. Section 2 is the architecture. Sections 3 to 6 follow the code: the instruction table and its two engines, the lazy devices and the event horizon that let compiled code and the interpreter agree to the instruction, hybrid code discovery, and the dispatcher. Section 7 is the verification, section 8 the firmware, section 9 the measurements, section 10 the accounting of hand-written against generated code, section 11 the relation to the book the project grew out of, and section 12 the open work.

> [!summary]
> - **One description of each instruction, two engines.** Every SM83 opcode is written once in `recomp/sm83.js`, as a C snippet over macros. The interpreter's `switch` and every compiled block are generated from those snippets, so the two engines cannot describe an instruction differently. A differential test against the book's executable SM83 specification checks 1,462,272 random vectors over all 500 legal opcodes, including the T-cycle of every memory access: 0 mismatches.
> - **The event horizon keeps interrupts exact.** Devices are lazy and compute their state only when asked. A compiled block runs only if its longest path finishes before the earliest time any enabled interrupt could fire or the frame's time budget ends; otherwise the interpreter steps. Both engines therefore take every interrupt at the same instruction boundary. The frame-budget half of that rule was added after a measured divergence at frame 2.
> - **Discovery is hybrid.** Walking the ROM statically finds only 8-42% of the code these games execute. Seeding the walk with what a profiled run executed finds 6,690, 12,505 and 16,259 instructions, and compiled code covers 93-95% of executed cycles; the interpreter handles the rest, including the code every game runs from RAM.
> - **The board produces the same frames as the host.** Each of 60 sampled frame hashes in 6,000-frame scripted runs is identical between the P4 and x86, for all three games, compiled and interpreted. Metroid II runs in real time at 59.73 frames/s using about 4% of one core. With drawing removed, compiled code is 1.50x faster than the interpreter on Metroid II and 1.10x on Super Mario Land 2, but 1.28x *slower* on Super Mario Land, where a compiled block call executes 1.19 instructions on average. About 98.6% of the machine code in the firmware is generated.

## 1. The problem

### 1.1 What is being compiled

The SM83 has eight 8-bit registers `A F B C D E H L`, paired as `AF BC DE HL`, a 16-bit stack pointer `SP` and a program counter `PC`. `F` holds four flags: zero (Z), subtract (N), half-carry (H) and carry (C). Instructions are one to three bytes long; the prefix byte `0xCB` selects a second page of 256 bit, rotate and shift instructions. Time is counted in T-cycles, 4,194,304 per second. A memory access occupies one M-cycle of four T-cycles, so `LDH A, [n8]` takes 12 T-cycles: the opcode fetch, the operand fetch, and the read of address `0xFF00 + n8` in the third M-cycle.

The 64 KB address space holds 16 KB of fixed ROM (`0x0000-0x3FFF`), a switchable 16 KB ROM window (`0x4000-0x7FFF`), video RAM, cartridge RAM (`0xA000-0xBFFF`), work RAM, the sprite table (OAM), the IO registers (`0xFF00-0xFF7F`), 127 bytes of high RAM (HRAM), and the interrupt-enable register `IE` at `0xFFFF`. All three cartridges use the MBC1 bank controller. A program writes to ROM addresses to talk to it: a write to `0x2000-0x3FFF` selects the bank visible at `0x4000-0x7FFF`.

| Game | Cartridge type | ROM | Banks | Cartridge RAM | CRC-32 |
|---|---|---|---|---|---|
| Super Mario Land (World) (Rev 1) | MBC1 | 64 KB | 4 | none | `2c27ec70` |
| Metroid II - Return of Samus (World) | MBC1 + RAM + battery | 256 KB | 16 | 8 KB | `dee05370` |
| Super Mario Land 2 (USA, Europe) (Rev 2) | MBC1 + RAM + battery | 512 KB | 32 | 8 KB | `635a9112` |

The ROMs are the user's copies. They never enter git; the generated C, which is derived from them, lives only under the ignored `build/` directory.

### 1.2 Why these games are hard to compile ahead of time

A static recompiler must decide, before the program runs, which bytes are instructions and what each one will do. Four properties of Game Boy games work against that.

**Banked ROM.** The address `0x4A3C` holds different code in each of Super Mario Land 2's 31 switchable banks. A piece of code is identified by the pair `(bank, pc)`, and a call from bank 0 into `0x4000-0x7FFF` lands in whichever bank the program selected at run time. A static walk that follows such a call does not know which bank to decode.

**Indirect jumps.** The games dispatch through jump tables: an `RST` instruction calls a short routine that reads a target address from a table placed directly after the `RST` and jumps to it with `JP HL`. The bytes after the `RST` are data, not a fall-through instruction, and the targets are visible only as data.

**Code in RAM.** Writing to register `0xFF46` starts an OAM DMA that copies 160 bytes into the sprite table; during the copy the CPU can only access HRAM. Every one of the three games copies a small routine into HRAM and runs it from there (the measured runs execute six distinct HRAM addresses per game). That code does not exist in the ROM at the address where it runs, and it could in principle change.

**Timing-sensitive devices.** The picture processing unit (PPU) draws the 160x144 screen one line at a time. Each line takes 456 dots (one dot is one T-cycle), and a frame is 154 lines, 70,224 T-cycles, 59.73 frames per second. The picture depends on *when* the program writes the scroll and palette registers. Super Mario Land keeps its status bar still while the level scrolls by changing the scroll register when the PPU reaches a particular line. A reader of the line counter `LY` must see the value for the exact T-cycle of the read. A translation that runs the CPU for a whole frame and draws afterwards produces a different picture.

### 1.3 What counts as correct

The project uses a strict definition: for the same ROM and the same input, the compiled build must produce the same machine state as the interpreter at every frame, and the board must produce the same frames as the development machine. "The same" means equal 32-bit FNV-1a hashes over the 23,040 pixel shades of a frame and equal T-cycle counts. This definition is testable because the runtime is deterministic (section 7.4), and it rules out every approximation that would make the translation easier, such as checking for interrupts only at block ends.

## 2. The architecture

The system has six parts. The table below names each one with its size in lines of source at `fdab5dc`.

| Part | Files | Lines | Runs on |
|---|---|---|---|
| Instruction table | `recomp/sm83.js` | 259 | host (Node.js) |
| Recompiler and interpreter generator | `recomp/discover.js`, `emit.js`, `gbrv-recomp.js`, `gen-interp.js` | 360 | host |
| Runtime: state, memory map, devices, dispatcher | `runtime/gb.h`, `gb_cpu.h`, `gb_core.c`, `gb_ppu.c`, `gb_interp.c`, `gb_run.c`, `gb_script.[ch]` | 1,046 | host and board |
| Span renderers (vendored from the book) | `runtime/ppu_span.[ch]` | 670 | host and board |
| Host harness | `host/main.c` (`gbrv-host`) | 318 | host |
| Firmware | `firmware/main/app_main.c`, `lcd.c`, `kbd.c`, `console.c` | 657 | board |

The runtime is portable C compiled twice: by the host's gcc for x86, where it is the test bed, and by `riscv32-esp-elf-gcc` 14.2 for the P4. The data flow from ROM to board is:

```mermaid
flowchart TD
    ROM["roms/GAME.gb<br/>(never committed)"]
    PROF["gbrv-host-profile --monkey SEED<br/>interpreter with a per-instruction hook"]
    P["profile: I bank pc / L bank pc lines"]
    RC["recomp/gbrv-recomp.js<br/>discover → blocks → emit"]
    GEN["build/games/GAME/gen/bankNN.c, program.c"]
    HOST["gbrv-host-GAME (x86)<br/>lockstep, equivalence"]
    FW["firmware (ESP-IDF)<br/>runtime + drivers + ROMs + blocks"]
    BOARD["PicoCalc ESP32-P4<br/>console on UART0"]
    TOOL["tools/gbrv.py<br/>flash, cmd, shot, compare, bench"]
    TBL["recomp/sm83.js<br/>one snippet per opcode"]
    INC["runtime/gen/interp_ops.inc<br/>interpreter cases"]
    ROM --> PROF --> P --> RC
    ROM --> RC
    TBL --> RC
    TBL -->|gen-interp.js| INC
    RC --> GEN --> HOST
    GEN --> FW
    INC --> FW
    FW -->|"esptool, app at 0x10000"| BOARD
    TOOL <-->|"serial: #HASH, #SHOT, #GBRV"| BOARD
    style TBL fill:#ffe9a8
    style BOARD fill:#cfe8ff
    style GEN fill:#e2f5d6
```

The instruction table appears twice in the diagram, feeding both the interpreter and the recompiler. That is the first design decision, and section 3 explains it.

## 3. One instruction table, two engines

### 3.1 Why one table

An interpreter and a recompiler both need a complete description of what each instruction does. If they keep separate descriptions, the descriptions will eventually disagree, and the disagreement appears as a game that works interpreted and fails compiled, hours into play. GBRV describes each instruction once, as a C snippet, and generates both engines from it. The interpreter instantiates the snippet with operands read from memory at run time; a compiled block instantiates it with operands that are constants known when the block was generated. The book this project grew out of (section 11) calls this difference the *binding time* of the operands. The behaviour of the instruction is the same text in both cases.

### 3.2 The snippet language

A snippet is plain C over a fixed set of local variables: the registers `A B C D E H L` (8-bit), `SP` (16-bit), the flags `FZ FN FH FC` (each 0 or 1), `cyc` (the current time in T-cycles), `npc` (the next PC, preset to the fall-through address) and `g` (a pointer to the machine). Macros in `runtime/gb_cpu.h` give the operations names:

| Macro | Meaning |
|---|---|
| `TICK(n)` | `cyc += n` |
| `RD(a)`, `WR(a, v)` | a bus access at the current `cyc`, through `gb_read8` / `gb_write8` |
| `HL`, `SET_HL(v)`, and the same for `BC`, `DE` | register pairs |
| `ADD8 ADC8 SUB8 SBC8 AND8 XOR8 OR8 CP8 INC8 DEC8` | 8-bit arithmetic with the SM83's flag rules |
| `ADDHL SPE DAA CPL SCF CCF RLCA RRCA RLA RRA` | the remaining arithmetic |
| `RLC RRC RL RR SLA SRA SWAP SRL BIT` | the `0xCB` page |
| `PUSH16 POP16` | stack accesses, one M-cycle per byte |

Timing is part of each snippet. `TICK` calls are placed so that every `RD` and `WR` happens at the T-cycle the hardware would perform it, because a read of `LY` or `STAT` returns the state of the PPU at that cycle. `OR8` shows how the flags are kept: four separate byte variables rather than a packed `F`, so that the C compiler can delete a flag assignment that no later instruction reads.

```c
#define OR8(v) do { A |= (uint8_t)(v); FZ = A == 0; FN = 0; FH = 0; FC = 0; } while (0)
```

### 3.3 A table entry

`recomp/sm83.js` builds two arrays of 256 entries, `BASE` and `CB`. Each entry carries the snippet and the metadata the recompiler needs:

```js
// LD A, [HL+]  (0x2A)
{ op: 0x2a, len: 1, mn: 'LD A, [HL+]', kind: 'seq', maxcyc: 8, defs: ['A', 'H', 'L'], writes: 'none',
  code: () => 'TICK(4); A = RD(HL); SET_HL(HL + 1); TICK(4);' }

// JR NZ, e8  (0x20)
{ op: 0x20, len: 2, mn: 'JR NZ, e8', kind: 'jrcc', cond: '!FZ', maxcyc: 12,
  code: (o) => `TICK(8); if (!FZ) { TICK(4); npc = ${o.rel}; }` }
```

`kind` is the control-flow class (`seq`, `jp`, `jr`, `call`, `rst`, `ret`, `reti`, `jphl`, `halt`, `ei`, their conditional forms, and `illegal`); discovery uses it to decide where execution can continue. `maxcyc` is the T-cycle count of the longest path; the dispatcher uses it to decide whether a block fits before the next event. `defs` lists the registers the snippet can write, so a block stores back only those. `writes` says where the instruction can write memory (`hl`, `n8`, `stack`, ...), which the emitter uses to decide where a block must check for a state change (section 4.4).

### 3.4 The generated interpreter

`node recomp/gen-interp.js` writes `runtime/gen/interp_ops.inc`, 517 lines, one `case` per opcode:

```c
case 0x20: { /* JR NZ, e8 */ npc = (uint16_t)(pc + 2); uint8_t n8 = gb_peek(g, (uint16_t)(pc + 1));
  TICK(8); if (!FZ) { TICK(4); npc = (uint16_t)((uint16_t)(pc + 2) + (int8_t)n8); } ends = 1; } break;
```

`runtime/gb_interp.c` (45 lines) includes the file inside a loop that holds the registers in locals for the whole run and stops at the first control transfer, at the horizon, or when a write has set the `resync` flag:

```c
static inline void interp(gb_t *g, uint32_t horizon, uint32_t max) {
  /* load A..L, SP, flags, cyc, pc from g into locals */
  for (;;) {
    uint8_t op = gb_peek(g, pc); int ends = 0;
    switch (op) { #include "gen/interp_ops.inc" }
    pc = npc;
    if (ends || g->resync || !BEFORE(cyc, horizon) || ++n >= max) break;
  }
  /* store the locals back into g */
}
```

### 3.5 A compiled block

The recompiler decodes the ROM with the same table and asks each entry for its snippet with constant operands. Here is one complete block as emitted for Super Mario Land: a memory copy loop at `0x05DE` in bank 0, seven instructions.

```c
static uint16_t b00_05de(gb_t *g) {
  uint32_t cyc = g->cyc;
  uint16_t npc;
  uint8_t A = g->a, B = g->b, C = g->c, D = g->d, E = g->e, H = g->h, L = g->l;
  uint8_t FZ = g->fz, FN = g->fn, FH = g->fh, FC = g->fc;
  uint16_t SP = g->sp;
top:
  /* 05de  LD A, [HL+] */
  TICK(4); A = RD(HL); SET_HL(HL + 1); TICK(4);
  /* 05df  LD [DE], A */
  TICK(4); WR(DE, A); TICK(4);
  if (g->resync) { npc = 0x05e0; goto out; }
  /* 05e0  INC DE */
  TICK(8); SET_DE(DE + 1);
  /* 05e1  DEC BC */
  TICK(8); SET_BC(BC - 1);
  /* 05e2  LD A, B */
  TICK(4); A = B;
  /* 05e3  OR A, C */
  TICK(4); OR8(C);
  /* 05e4  JR NZ, $05de */
  npc = 0x05e6;
  TICK(8); if (!FZ) { TICK(4); npc = 0x05de; }
  if (npc == 0x05de && !g->resync && !BEFORE(g->horizon, cyc + 52)) goto top;
  goto out;
out:
  g->cyc = cyc; g->a = A; g->b = B; g->c = C; g->d = D; g->e = E; g->h = H; g->l = L;
  g->fz = FZ; g->fn = FN; g->fh = FH; g->fc = FC;
  return npc;
}
```

Four properties of the emitted code carry most of the performance and correctness argument:

- Registers are loaded into locals at entry and stored at exit. Inside the function gcc can keep them in RV32 registers and delete flag assignments no instruction reads: `OR8` sets `FN`, `FH` and `FC`, and the loop's next iteration overwrites them before anything reads them. Registers the block never writes are not stored (`SP` is loaded but not stored here).
- The block checks `g->resync` after `WR(DE, A)`, because `DE` is not a constant and could point at an IO register or at the MBC. A write to a constant address in ordinary RAM gets no check, and a constant WRAM or HRAM address becomes a direct array access.
- A block whose last instruction jumps to its own start becomes a loop inside the function. It repeats only while another iteration, 52 T-cycles at most, still fits before `g->horizon`. A copy of several kilobytes therefore runs in one call without returning to the dispatcher.
- The function returns the next PC. The dispatcher, not the block, decides what runs next.

### 3.6 How the table is checked

The imported book contains an executable SM83 specification in JavaScript (`lib/sm83/spec.js`) whose own record against the SingleStepTests suite is 498 of 500 legal opcodes in agreement in state, RAM and every M-cycle of bus activity; the two exceptions are the low-power instructions HALT and STOP. A subagent built `make cpu-test` (`tests/cpu/`), which generates random machine states, runs one instruction with the book's specification, and replays the same instruction through the generated interpreter, comparing registers, flags, the T-cycle count, and the address, value and T-cycle of every memory access. The test covers all 500 legal opcodes (244 base opcodes other than `0xCB` and the 11 illegal ones, plus 256 CB opcodes). Arithmetic opcodes get exhaustive vectors over A, the operand and the carry-in (131,072 each).

```
cpu_vectors [test-bus (logged RD/WR)]: 500 opcodes, 1462272 vectors (93978 data accesses), 0 mismatching vectors in 0 opcodes
cpu_vectors [flat (production RD/WR)]: 500 opcodes, 1462272 vectors (93978 data accesses), 0 mismatching vectors in 0 opcodes
```

A test that never fails proves nothing until it has been seen to fail. The subagent seeded 19 deliberate bugs into a copy, one at a time: `POP AF` taking `A` from the low byte, `EI` enabling interrupts at once instead of one instruction later, `RETI` popping one M-cycle late, `BIT n, [HL]` testing bit n+1, and fifteen others. All 19 were detected at the right opcode; the timing bugs only by the logging bus build, for example `bus: access 0: r 8c98=12 @T8, spec r 8c98=12 @T4` for the late `RETI`.

## 4. Lazy devices and the event horizon

### 4.1 Lazy devices

No device in the runtime runs on its own. Each keeps the time it has been brought up to and advances only when asked: `gb_ppu_catch_up(g, t)` processes every dot before `t`, the timer computes how many `TIMA` increments happened since its last update, and the serial port checks whether its transfer has completed. A device is asked when the CPU accesses one of its registers, with the T-cycle of the access, and when the dispatcher reaches the next scheduled event. Most instructions touch no device, so most of the time no device code runs at all.

Memory accesses decide this with a page table. `gb_read8` looks up one of 256 page pointers; a non-NULL pointer means the access has no side effect and is a plain array access. ROM, video RAM reads, work RAM and enabled cartridge RAM are fast pages. IO registers, HRAM, OAM, writes to ROM (the MBC) and writes to video RAM, OAM and cartridge RAM take the slow path, `gb_read_slow` / `gb_write_slow`, which receives the access time.

```c
static inline uint8_t gb_read8(gb_t *g, uint16_t a, uint32_t cyc) {
  const uint8_t *p = g->rmap[a >> 8];
  if (p) return p[a & 0xff];
  return gb_read_slow(g, a, cyc);
}
```

Video RAM writes are slow on purpose. The PPU must be caught up to the time of the write before the tile data changes, or a part of a line that the hardware had already drawn would be drawn with the new data.

### 4.2 The PPU and span renderers

`runtime/gb_ppu.c` (148 lines) implements the timing: on a visible line, dots 0-79 are mode 2, dots 80-251 mode 3 (drawing; fixed at 172 dots in this model), the rest mode 0; lines 144-153 are mode 1, and the start of line 144 requests the VBlank interrupt. Drawing is delegated to a *span renderer*, a function `span(p, y, p0, p1)` that draws pixels `p0` to `p1 - 1` of line `y` using the registers as they are at that moment. Pixel `x` belongs to dot `80 + x`. When the PPU is caught up during mode 3, it draws the pixels whose dots have passed.

The following trace shows a write to the horizontal scroll register `SCX` during line 40:

```
dot      0 ....... 79 | 80 ................................ 239 | 240 ..... 455
         mode 2        | mode 3: pixels 0 .. 159                 | mode 0
the game writes SCX at dot 150:
    gb_write_slow → catch the PPU up to dot 150 → span(40, 0, 70) with the old SCX
    then SCX changes
end of mode 3 (dot 252), at the next catch-up:
    span(40, 70, 160) with the new SCX
```

The line is drawn in two spans with two scroll values, as the hardware draws it. The renderers are the book's Chapter 12 code, vendored as `runtime/ppu_span.c`: `ppu_span_ref` draws one pixel at a time, `ppu_span` one tile row at a time, and `ppu_span_packed` and `ppu_span_words` (the default) four pixels per 32-bit word.

### 4.3 The horizon

The lazy design creates a problem for compiled code. An interrupt becomes pending when a device reaches some time, for example the start of line 144 for VBlank. The interpreter could check for pending interrupts after every instruction, but a compiled block of 20 instructions does not, and if the interrupt fell in its middle the block would run past the point at which the hardware takes it. The fix must keep the blocks free of per-instruction checks.

`gb_reschedule` computes `next_event`: the earliest time at which any device can set an `IF` bit **whose `IE` bit is set**, or begin VBlank, which ends the frame. For the PPU that is the start of line 144, the start of line `LYC` when the LYC interrupt is enabled, or the next mode boundary when a mode interrupt is enabled. For the timer it is the next `TIMA` overflow when the timer interrupt is enabled. Any write that can change these times (`IE`, `IF`, `STAT`, `LYC`, `LCDC`, the timer registers, the serial control) recomputes `next_event`.

The dispatcher then applies one rule:

```
horizon = min(next_event, end of this frame's time budget)
if a block exists at (bank, PC) and cyc + block.maxcyc <= horizon:
    run the block
else:
    interpret until a control transfer, the horizon, or a resync
```

The argument that this is exact has two steps. A block that starts at time `t` with `t + maxcyc <= horizon` ends no later than `horizon`, so no enabled interrupt can become pending during it. And the interpreter checks after every instruction whether `cyc` has reached the horizon, so near an event it advances one instruction at a time and returns to the dispatcher at the first instruction boundary at or after the event, which is where the hardware takes the interrupt. Both engines therefore take each interrupt at the same boundary. Interrupt sources whose `IE` bit is clear do not limit the horizon; their `IF` bits are computed when a program reads `IF`.

The rule costs coverage only near events. On the host, compiled blocks executed 93-95% of the cycles spent executing instructions; on the board, 94.5-95.4% (section 9).

### 4.4 Resync

A block can change the events itself, for example by writing `IE` or `STAT`, or change which code is mapped, by switching the ROM bank. The slow-path write sets `g->resync`. The block checks the flag after each write that can reach the slow path and returns to the dispatcher at the next instruction, which then recomputes the horizon and looks up the block in the new bank. The interpreter's loop checks the same flag.

### 4.5 The frame-budget divergence

The first version of the horizon was `next_event` alone. Lockstep checking (section 7.2) passed, but the end-to-end comparison of a compiled run with an interpreter-only run failed at frame 2. The compiled run reached the end of frame 2 at `cyc` 141,536, the interpreted run at 135,900.

The cause was a combination of a quiet period and a self-loop. While a game initialises with the LCD off, no device can raise an enabled interrupt and the PPU does not reach VBlank, so `next_event` is effectively infinite. The dispatcher ends a frame when 70,224 T-cycles have passed, but it checks that only between blocks. A self-looping block such as `b00_05de` kept iterating far past the frame's limit, while the interpreter returned to the dispatcher after each iteration and stopped on time. The frame boundary moved by 5,636 T-cycles. Input is applied at frame boundaries, so the next frame's key presses arrived at a different time and the two runs separated permanently.

The fix made the frame budget part of the horizon: `g->horizon = min(next_event, limit)`, read by the dispatcher, the interpreter, and the loop condition inside every block. After it, every frame hash and cycle count of 8,000-frame runs was identical for all three games. The lesson extends beyond this bug: two engines must agree not only on what each instruction does but on where they stop, because the stopping points are where the outside world (input, frame output) is observed.

## 5. Hybrid discovery

### 5.1 Why a static walk is not enough

To compile a ROM ahead of time, the recompiler must know which bytes are code. The book's discovery module, run by a subagent on the three ROMs and measured against the set of `(bank, pc)` pairs actually executed in 600 frames, found:

| Book analysis | SML | Metroid II | SML2 |
|---|---|---|---|
| recursive descent | 8.3% | 16.5% | 8.7% |
| value analysis | 15.8% (5.3 s) | 38.9% (40.8 s) | 42.0% (473 s) |
| recursive descent over all banks | 49.9% | 69.0% | 91.5% |
| linear sweep | > 99.9%, but decodes data as code | | |

Recursive descent stops at every `JP HL` and every call into the switchable bank from bank 0. Trying every bank finds more but decodes the same addresses in banks where they are data. Each game executes only one to three distinct `JP HL` sites in the measured run, and the code behind them is invisible to a walk that cannot compute `HL`.

### 5.2 Profiling

GBRV therefore runs the game first. `gbrv-host-profile` is the host harness compiled with `GB_PROFILE`, which makes the interpreter call a hook before each instruction. It writes two kinds of lines:

```
I 3 4a3c     an instruction at bank 3, 0x4A3C was executed
L 3 4a3c     control arrived at bank 3, 0x4A3C by a transfer (jump, call, return, interrupt)
```

Input comes from a key script (`"300:start:5,400:start:5"`: press START at frame 300 for 5 frames, ...) followed by a seeded *monkey*: random key segments of 4-60 frames from a xorshift32 generator, with START and SELECT pressed rarely. `tools/recompile-game.sh` profiles six seeds of 20,000 frames each. The same input code (`runtime/gb_script.c`) runs on the host and on the board, which is what makes the cross-machine comparison of section 7.3 possible.

### 5.3 The walk

`recomp/discover.js` (128 lines) seeds a static walk with the profile and lets the static walk extend it:

```
seeds  = RST vectors 0x00-0x38, interrupt vectors 0x40-0x60, entry 0x100
       + every I line + every L line
walk(bank, pc):
    decode with the instruction table
    stop at an illegal opcode, or at an instruction crossing 0x4000 or 0x8000
    follow the fall-through unless the instruction ends control (jp, jr, ret, reti, jp hl)
        after an RST: only if the profile executed the next address  (a jump table may follow)
    follow a constant target:
        in 0x0000-0x3FFF: always (bank 0 is fixed)
        in 0x4000-0x7FFF: only from code in the same bank (from bank 0 the bank is a run-time value)
```

The two conditional rules encode the obstacles of section 1.2. The RST rule keeps the walk from decoding a jump table as instructions; the bank rule keeps it from guessing a bank. Where the profile has seen the code, the profile supplies the bank. The statistics file of each run counts the places where the walk stopped for these reasons (`rstStops`: 1, 4, 8; `unknownBank`: 20, 45, 47 for SML, Metroid II, SML2).

### 5.4 Blocks

A *leader* is an address where control can arrive other than by falling through: a transfer target, the address after a block-ending instruction, or a profile `L` line. A block runs from a leader through consecutive instructions to the first instruction that ends control, the next leader, or 48 instructions. A block cut by the length limit leaves its fall-through address as another block start, so the dispatcher finds a block there instead of interpreting.

### 5.5 Results

| | SML | Metroid II | SML2 |
|---|---|---|---|
| instructions the profile executed | 4,718 | 8,740 | 9,049 |
| instructions discovery found | 6,690 | 12,505 | 16,259 |
| blocks | 2,604 | 2,921 | 3,786 |
| mean block length (static, instructions) | 2.57 | 4.28 | 4.29 |
| generated C | 47,807 lines | 63,873 lines | 83,000 lines |
| RV32 text on the P4 | 436,286 B | 583,227 B | 907,383 B |
| recompile time | 77 ms | 113 ms | 130 ms |

The static walk adds 42-80% to what the profile saw. Code that neither found is interpreted when it runs; the dispatcher records each such `(bank, pc)` through its `on_miss` hook, and `gbrv-recomp.js` accepts those records as additional leaders (`M bank pc` lines). Feeding the board's records back is open work (section 12).

## 6. The dispatcher

`gb_run_frame` (in `runtime/gb_run.c`, 121 lines) runs one frame: until the PPU begins VBlank, or until 70,224 T-cycles pass while the LCD is off.

```
limit = cyc + 70224
while the frame is not done and cyc < limit:
    if cyc >= next_event:        catch the devices up; recompute next_event
    if stopped:                  skip time
    if halted:                   wake if IE & IF != 0, else skip to min(next_event, limit)
    if ei_pending:               interpret one instruction, then IME = 1
    if IME and IE & IF != 0:     dispatch the interrupt (20 T-cycles)
    horizon = min(next_event, limit)
    block = lookup(bank of PC, PC)
    if block and cyc + block.maxcyc <= horizon:   PC = block.fn(g)
    else:                                          interpret to a transfer, the horizon or a resync
```

`HALT` sets a flag, and the dispatcher skips time to the next event, so a halted Game Boy costs one pass of the dispatcher loop per event. The games halt for most of each frame. `lookup` checks a 4,096-entry direct-mapped cache keyed by `(bank, pc)` and, on a cache miss, binary-searches the bank's sorted table. Any PC at `0x8000` or above is interpreted unconditionally: that address range is RAM, where code can be written, and every game's OAM DMA routine runs there.

## 7. Verification

### 7.1 Four checks

Each check catches a class of mistake the others cannot.

| Check | Command | What it establishes | Result |
|---|---|---|---|
| CPU oracle | `make cpu-test` | each instruction equals the book's specification, including access timing | 1,462,272 vectors, 0 mismatches |
| Lockstep | `gbrv-host-GAME ROM --lockstep` | each compiled block leaves the machine exactly as the interpreter does | 0 mismatches in 1,795,514 (SML), 454,835 (Metroid II), 888,952 (SML2) blocks |
| Equivalence | `tools/recompile-game.sh GAME` | the whole run, including the dispatcher, interrupts and frame boundaries, is identical compiled and interpreted | every frame hash and cycle count equal over 8,000 frames |
| Cross-machine | `tools/gbrv.py compare GAME 6000 MODE` | the P4 build equals the x86 build | 60 of 60 sampled hashes equal, all games, both modes |

### 7.2 Lockstep

The host harness installs an `on_block` hook. Before each block it copies the machine into a shadow; the copy rewrites the page pointers to point into the shadow's own memory. After the block, it runs the interpreter on the shadow until the shadow's time reaches the block's end time, then compares registers, flags, `PC`, `cyc`, `IME`, all RAMs, video RAM, OAM, cartridge RAM, `IF`, the ROM bank, `LY` and `TIMA`. The first lockstep run reported a failure:

```
lockstep: block bank 2 pc 05de differs in a (block pc=05e6 cyc=4411864; interp pc=05e2 cyc=4273164)
```

The block was correct. The harness stopped the shadow interpreter after 10,000 instructions, and a self-looping copy block had run longer than that internally. Raising the guard to 50,000,000 removed the failure. Lockstep is a property of single blocks, which is why it passed while the frame-budget bug of section 4.5 was present: each block was right, and the bug was in where the sequence of blocks stopped.

### 7.3 Equivalence and the board

The equivalence check runs the same host binary twice, with and without `--no-blocks`, printing each frame's hash and cycle count, and compares the outputs byte for byte. The cross-machine check runs `gbrv-host-GAME` with the key script and monkey seed 77, sends the same `run 6000 KEYS 77:500 100` command to the board, and compares each `#HASH frame hash cycles` line the board prints.

```
metroid2 compiled: 60 hashes compared, 0 differ
metroid2 interp: 60 hashes compared, 0 differ
sml compiled: 60 hashes compared, 0 differ
sml interp: 60 hashes compared, 0 differ
sml2 compiled: 60 hashes compared, 0 differ
sml2 interp: 60 hashes compared, 0 differ
```

The final hashes of the 6,000-frame runs are `8765ecc5` (Metroid II), `f788b9ff` (SML) and `7aac6b31` (SML2), the same on both machines and in both modes.

### 7.4 Why bit-identical results are achievable

Equality of hashes across two compilers and two instruction sets is possible because the runtime has no source of nondeterminism: it reads no clock, runs on one thread, applies input only at frame boundaries from a seeded script, and uses fixed-width integer types without undefined behaviour. A hash mismatch is therefore always a defect, never noise, and the first differing frame bounds where to look. The hash covers the pixel shades, not the CPU state; the CPU state is covered by lockstep and by the cycle count printed with each hash.

## 8. The firmware

### 8.1 The board

The PicoCalc used here has an ESP32-P4 revision v1.3 (a Waveshare ESP32-P4-WIFI6 core): two RV32IMAFC cores at 360 MHz, which is the only clock ESP-IDF 5.4.2 offers for this revision, 768 KB of internal SRAM, 32 MB of PSRAM at 200 MHz and 32 MB of flash. The LCD is an ST7365P, 320x320 pixels, RGB565 big-endian, on SPI2. The keyboard is an STM32 at I2C address `0x1F`. The console is UART0 at 115200 baud through a CH343 USB bridge. Code in the firmware image executes from flash through a cache.

### 8.2 Tasks

| Task | Core | Priority | Job |
|---|---|---|---|
| `emu` | 1 | 5 | runs `gb_run_frame` paced to 59.73 Hz; executes every console command between frames |
| `lcd` | 0 | 4 | draws the newest finished frame at 2x on the LCD |
| `kbd` | 0 | 5 | polls the keyboard controller every 20 ms |
| `console` | 0 | 3 | reads lines from UART0 and queues them to `emu` |

The machine state `gb_t` is 107,776 bytes and lives in internal SRAM, because every instruction touches it. The ROM is copied to PSRAM at start-up and on each game switch. Only the `emu` task touches `gb_t`: console commands are queued to it and executed between frames, so the firmware needs no locks around the machine. The idle-task watchdog is disabled for core 1, so the emulation loop never has to yield.

```mermaid
sequenceDiagram
    participant E as emu (core 1)
    participant L as lcd (core 0)
    participant P as ST7365P (SPI2, 40 MHz)
    E->>E: gb_run_frame (span renderer writes 160x144 shades)
    E->>L: offer_frame: if lcd is idle, copy 23,040 shades, notify
    Note over E: if lcd is busy the frame is not shown, emulation continues
    L->>L: map shades through the palette into a 32 KB bounce buffer
    L->>P: queue DMA transaction (16 Game Boy lines = 20,480 bytes)
    L->>L: fill the other bounce buffer while the first is on the wire
    E->>E: wait until the next 16,742.7 µs frame slot
```

### 8.3 The LCD path

The picture is scaled 2x to 320x288 and placed at rows 16-303. A full picture is 320 x 288 x 2 = 184,320 bytes; at 40 MHz that is 36.9 ms on the wire, so the panel shows about 20 pictures per second while the game runs at 59.73. The measured status line reports `"lcd_fps":20.0`. The data goes through two 32 KB DMA-capable bounce buffers in internal RAM, filled alternately: ESP-IDF's SPI driver would otherwise copy a PSRAM buffer into a newly allocated internal buffer for every transaction. Each buffer holds 16 Game Boy lines (two panel rows each), and a buffer is refilled only after the transaction queued two chunks earlier has completed.

At the time of writing, the LCD path is the active line of work: the user asked whether SPI can be faster, the firmware gained a `lcd mhz N` command that changes the clock at run time (80 MHz is the peripheral's limit, and a note in the ds-js-os display driver records ghosting at 80 MHz on this panel) and an update that sends only the Game Boy lines that changed since the previous picture. Neither change had been measured when this report was written.

### 8.4 The keyboard and its failure mode

Each keyboard register read is a write of the register number, a 2 ms wait, and a read. A 20 ms poll reads the status register `0x04` (FIFO count in bits 0-4) and then that many two-byte FIFO entries from `0x09` (state: 1 pressed, 3 released; key code). Arrows map to the D-pad, X/K/L to A, Z/J to B, Enter to START, Space and Backspace to SELECT; F1-F3 choose a game, F5 switches between compiled and interpreted mode, Esc resets.

The controller has a failure mode that shaped the tooling: if the P4 resets in the middle of an I2C transaction, the controller stops acknowledging its address until the PicoCalc is power-cycled. The firmware's `hold` command stops polling between transactions, and `tools/gbrv.py flash` sends it before flashing. The driver also attempts recovery (3.5 s of bus silence, then a new bus instance) and logs each attempt. After the first flash and the connection resets described in section 8.5, the controller stopped acknowledging; three recovery attempts did not clear it, and the status lines report `"kbd":0` until the PicoCalc is power-cycled.

### 8.5 The console, and opening the port without a reset

The console protocol is one command per line, and every reply ends with `#OK <command>`. Machine-readable lines start with `#`: `#GBRV {json}` for status and run summaries, `#HASH frame hash cycles` for frame hashes, and `#SHOT 160 144 2bpp ...` followed by base64 lines and `#END crc32` for a frame capture. Normal play is paced to real time; the `run FRAMES KEYS SEED:START EVERY` command resets the game and runs unpaced, as fast as the core allows, offering every 32nd frame to the LCD, which is why the screen moves quickly through the game during a comparison.

The CH343's DTR and RTS lines drive the P4's boot-strap pin (IO0) and its enable pin (EN) through the standard Espressif auto-reset circuit. The first version of the host tool reset the board on every connection: replies began with `rst:0x1 (POWERON)` and the tool timed out waiting for `#OK`. The cause was the order in which the modem lines were cleared.

| DTR | RTS | Effect on the P4 |
|---|---|---|
| 1 | 1 | none (the circuit cancels) — the state the kernel sets on open |
| 0 | 1 | EN pulled low: **reset** |
| 1 | 0 | IO0 pulled low: harmless while EN is high |
| 0 | 0 | none |

Opening the port sets (1, 1). The tool then cleared DTR first, passing through (0, 1) for a moment, which reset the board. Clearing RTS first passes through (1, 0) instead. After the change, successive connections saw a continuous frame counter (`#HASH 552 ...`, then `#HASH 624 ...`).

### 8.6 Flash safety

The board shipped running `picocalc-os-p4`, a JavaScript operating system from the ds-js-os project. Before the first flash the bootloader region and the 8 MB application partition were read back into `backups/` (ignored by git). The firmware's partition table is a byte-for-byte copy of picocalc-os's (SHA-256 of the built table `72721dc3...`), so `tools/gbrv.py flash` writes only the application at `0x10000` and leaves the bootloader, NVS and the FAT partition with the user's files untouched. A flash writes 3.27 MB (1.34 MB compressed) in about 28 s and is verified by hash.

## 9. Measurements

### 9.1 Real time

Paced at 59.73 frames/s on the Metroid II title screen, the emulation core spends 0.64-0.69 ms per 16.74 ms frame, a load of 3.8-4.1%:

```
#GBRV {"ev":"status","game":"metroid2","mode":"compiled","renderer":"words","fps":59.73,"emu_us":690,
       "emu_us_max":1068,"load":0.041,"compiled_share":0.9567,"lcd_fps":20.0,"frames":594,...}
```

### 9.2 Where the time goes: the bench

To separate the CPU from drawing, the firmware gained a renderer `none` whose span function does nothing. Then `tools/gbrv.py bench` ran each game for 3,000 unpaced frames of the same scripted input with three renderers in both modes. All numbers are microseconds of the emulation core per Game Boy frame, measured on the board.

| Game | Mode | `none` | `words` (default) | `ref` |
|---|---|---|---|---|
| Metroid II | compiled | 305.2 | 910.7 | 2,333.6 |
| Metroid II | interpreted | 457.5 | 990.2 | 2,433.6 |
| SML | compiled | 414.6 | 947.8 | 2,233.6 |
| SML | interpreted | 323.9 | 803.1 | 2,104.2 |
| SML2 | compiled | 585.6 | 1,172.8 | 2,494.2 |
| SML2 | interpreted | 645.2 | 1,138.6 | 2,491.6 |

The game's execution does not depend on what the renderer writes, so the CPU work is the same in all three columns of a row, and the difference between columns is the cost of rendering. Subtracting gives the following derived numbers:

| Game | Mode | `words` − `none` | `ref` − `none` | interpreted ÷ compiled, `none` |
|---|---|---|---|---|
| Metroid II | compiled | 605.5 | 2,028.4 | 1.50 |
| Metroid II | interpreted | 532.7 | 1,976.1 | |
| SML | compiled | 533.2 | 1,819.0 | 0.78 |
| SML | interpreted | 479.2 | 1,780.3 | |
| SML2 | compiled | 587.2 | 1,908.6 | 1.10 |
| SML2 | interpreted | 493.4 | 1,846.4 | |

Three conclusions follow.

- **Rendering is now the largest single cost.** The default `words` renderer takes 479-606 µs per frame, 43-66% of the emulation core's time. The one-pixel-at-a-time `ref` renderer takes 1,780-2,028 µs, 3.3 to 3.7 times as much. The PIE port of the book's vector renderer (section 12) targets this cost directly.
- **Compiled code is faster on two games and slower on one.** Without rendering, compiled Metroid II is 1.50x faster than interpreted and SML2 1.10x faster, but compiled SML is 1.28x slower (414.6 against 323.9 µs). On the x86 host compiled code is faster for all three.
- **Rendering costs more in compiled mode.** For every game and both renderers, the same rendering work takes 39-94 µs more per frame when the CPU runs compiled code. This is consistent with the compiled code (0.4-0.9 MB, executed from flash through the cache) evicting the renderer and runtime from the cache, where the 37 KB interpreter does not. It is a hypothesis; the cache has not been measured directly.

With `renderer none` every game reports the same frame hash, `ba80e5c5`, because nothing is drawn. Those runs measure time and check nothing; correctness comes from the `words` runs, whose hashes are equal across modes.

### 9.3 Why compiled SML loses

The run summaries of the 6,000-frame comparison runs give an exact measure of how much work one block call does. The compiled and interpreted runs execute the same instruction stream (their hashes and cycle counts are identical), so the instructions executed inside blocks equal the interpreted run's instruction count minus the instructions the compiled run still interpreted.

| Game | instructions, interpreted run | interpreted in compiled run | block calls | instructions per block call (derived) |
|---|---|---|---|---|
| SML | 4,273,817 | 263,629 | 3,358,297 | 1.19 |
| Metroid II | 6,645,642 | 364,243 | 1,122,351 | 5.60 |
| SML2 | 8,811,424 | 396,585 | 1,848,030 | 4.55 |

The ordering matches the speedups: the game whose block calls execute the most instructions per call gains the most, and SML, at 1.19 instructions per call, loses. The inference is that each call pays a fixed cost (one pass of the dispatcher loop, the lookup, the horizon test, and the load and store of the registers) and that for about one instruction this cost exceeds the cost of interpreting it; it has not yet been measured separately. Which SML code produces so many single-instruction calls has not been identified either; the static mean block length is 2.57, so the frequently executed blocks are shorter than the average block. The measurement also contains a lesson about the harness: the first bench reported `none` within 3 µs of `words` (884.1 against 887.3 for Metroid II) because `run` reloads the game, which re-applied the renderer by name from a pointer into the reused command-line buffer, silently selecting `words`. Making the names constants fixed it; the table above is from the corrected firmware.

### 9.4 Host

On x86 with gcc `-O2`, the interpreter alone runs 35,000-60,000 Game Boy frames per second, and lockstep runs at 400-1,500 frames per second.

## 10. How much is written by hand

The user asked how much C and runtime the project needs compared with what the compiler generates. The table counts RV32 machine code in the firmware built from the `fdab5dc` sources.

| Part | Source | RV32 text |
|---|---|---|
| state, memory map, devices, dispatcher, input scripts (hand-written) | 1,046 lines (`runtime/`) | about 9.0 KB |
| interpreter (generated from `sm83.js`) | 517 lines | 37,262 B |
| span renderers (the book's code) | 670 lines | 6,292 B |
| PicoCalc platform: LCD, keyboard, console, tasks | 657 lines | 12,785 B (+138,272 B data and bss, of which the static `gb_t` is 107,776 B) |
| SML blocks (generated) | 47,807 lines | 436,286 B |
| Metroid II blocks (generated) | 63,873 lines | 583,227 B |
| SML2 blocks (generated) | 83,000 lines | 907,383 B |

The hand-written and book-derived machine code totals about 28 KB; the generated code, the interpreter and the three games, totals 1,964,158 bytes, or about 98.6% of the machine code. The recompiler that produces it is 619 lines of JavaScript, and the instruction table is 259 of those. Two parts could still move from hand-written to generated: the device models, which follow a specification closely enough to be generated from one, and the C compilation step itself, which the book's own RV32 backend could replace (section 11). The platform drivers remain hand-written.

## 11. Relation to the book "One Machine, Many Targets"

The repository imports the workspace of a book, *One Machine, Many Targets* (`imports/one-machine-many-targets/book/`), about translating the Game Boy's CPU to other machines. The book's hosts are JavaScript, RV32 measured by counting instructions in an interpreter, and WebAssembly. GBRV takes its ideas onto real hardware with commercial games.

| Book | What it provides | Use in GBRV |
|---|---|---|
| Ch. 1, `lib/sm83/spec.js` | executable SM83 specification, checked against SingleStepTests | oracle of `make cpu-test` (section 3.6) |
| Ch. 2, `lib/gb/machine.js` | lazy devices, catch-up, lookahead scheduling | `gb_core.c`, `gb_ppu.c`, the event horizon (section 4) |
| Ch. 3 | interpreter and translator as one specializer at two binding times | one table, two engines (section 3) |
| Ch. 7, `lib/static/discover.js`, `tools/host/static.js` | discovery, blocks, a fallback dispatcher, hybrid recompilation | `discover.js`, `gb_run.c`; the book's discovery measured on these games (section 5.1) |
| Ch. 11 | devices remain in the host, the CPU is compiled | the same division |
| Ch. 12, `lib/ppu/span.c` | span renderers and a model of PIE | `runtime/ppu_span.c`; a real-PIE port is open |

Two departures are deliberate. The book's own RV32 backend (Chapters 9-11) is not used: blocks go through C and gcc, which was the quickest way to get correct code running on the chip and lets gcc do register allocation and dead-flag elimination. And the book's fifth renderer, `ppu_span_vec`, is written in custom instruction encodings that only the book's interpreter executes; it would trap on the P4, so it is compiled out until it is ported to the P4's real PIE instructions.

## 12. Open work

1. **Make compiled code faster than the interpreter on every game.** Section 9.3 points at per-call overhead. The candidates are chaining blocks whose successor is statically known (the book's goto linkage), superblocks that continue across conditional branches, and fewer register loads and stores at block boundaries. Running the image from PSRAM (`CONFIG_SPIRAM_XIP_FROM_PSRAM`) tests the cache hypothesis of section 9.2. `tools/gbrv.py bench` with `renderer none` measures each change.
2. **A faster span renderer.** Port `ppu_span_vec`'s operations to real PIE instructions, check on the board that every pixel equals `ppu_span_words`, and measure.
3. **A faster panel.** Measure `lcd mhz` and the changed-lines update, check 80 MHz by eye for ghosting, and apply the prior measurements a survey subagent is collecting from earlier PicoCalc projects.
4. **Close the hybrid loop.** Collect `misses` from the board after real play and feed them to `gbrv-recomp.js` as leaders.
5. **Saves.** Write cartridge RAM to flash when it changes.
6. **Sound.** An APU and the PicoCalc's audio output.
7. **The book's backend.** Emit the book's Host IR and compile it with its RV32 backend; recompiled code could then be loaded into PSRAM over serial at run time instead of being flashed.
8. **DMG quirks not yet modelled.** The HALT bug (HALT with `IME = 0` and an interrupt pending), the LY=153 timing, and the STAT write quirk. None of the three games has been observed to need them.

## 13. Sources

- Repository: `/home/manuel/code/wesen/2026-12-04--gb-riscv32` (commits `5271ac5` runtime, `96e92cc` recompiler, `2b13b8a` CPU oracle, `fdab5dc` firmware, `baf44c6` diary).
- Ticket: `ttmp/2026/12/04/GBRV-001--compile-metroid-ii-and-super-mario-land-to-rv32-on-a-serial-connected-esp32-p4/`
  - `design-doc/01-intern-guide-game-boy-games-recompiled-to-rv32-on-the-picocalc-esp32-p4.md` — the newcomer's guide, with the API and file reference.
  - `reference/01-picocalc-esp32-p4-platform-reference.md` — the board: pins, LCD, keyboard, flash layout.
  - `reference/02-book-codebase-map-for-the-gb-to-rv32-recompiler.md` — what the book's code provides and what was reused.
  - `log/01-diary.md` (main), `log/03-diary-book-survey.md` (book discovery numbers), `log/04-diary-cpu-oracle-test.md` (the oracle and the 19 seeded bugs).
- Per-game statistics: `build/games/GAME/gen/stats.json` (generated, not committed).

## Correction and follow-up (2026-12-04, later the same day)

Two statements above were wrong, and both errors were found by measurement after this report was written. The
sections above are kept as written; this section supersedes them where they disagree.

**The games ran at half speed.** "Metroid II runs in real time at 59.73 frames/s using about 4% of one core" counted
calls of `gb_run_frame`, not Game Boy frames. The games halt until VBlank, so a frame ends exactly at VBlank time `V`
and the next frame's 70,224-cycle limit falls exactly on the next VBlank. The loop tested the limit before servicing
the events due at that time, returned with VBlank unserviced, and the next call serviced it and returned at once: two
calls per Game Boy frame. Paced at one call per 16.74 ms, the board ran the games at 29.8 frames/s (900 frames in
30.20 s of host time). The fix services due events before the limit test (`runtime/gb_run.c`, commit 8fbf1b0); the
board now executes 4.1935 M Game Boy cycles per host second (hardware: 4.1943 M). Every per-frame cost quoted above is
per call, about half the true per-frame cost. The hash equalities stand: the host and the board shared the same loop,
which is also why no verification layer caught the bug.

**Compiled SML was slower because of the profiler, not because of a fixed per-call cost.** The open question of
section 9 ("which SML code produces so many single-instruction calls") has an answer. Counting calls per block
(`gbrv-host --block-stats`) showed SML's wait loop at `0:3ef9`-`0:3efb` compiled as three one-instruction blocks,
about 443,000 calls each per 20,000 frames. The profiler marked as a leader every address reached other than by falling
through, including the address an interrupt handler's `RETI` returns to; over 120,000 profiled frames the interrupts
returned into every instruction of the loop. The runtime now reports each interrupt dispatch with its return address
(`gb_t.on_irq`), and the profiler does not mark those addresses (commit 269b431). SML went from 2,806 blocks of mean
length 2.44 to 1,599 blocks of mean length 4.27.

**Corrected board measurements** (unpaced, 3,000 frames, µs per Game Boy frame of 16,742 µs):

| Game | CPU only: compiled / interpreted | with `words` drawing: compiled / interpreted |
|---|---|---|
| Metroid II | 588.1 / 945.2 (−38%) | 1,795.1 / 1,996.7 |
| Super Mario Land | 419.6 / 698.0 (−40%) | 1,409.4 / 1,650.4 |
| Super Mario Land 2 | 1,183.2 / 1,333.3 (−11%) | 2,298.0 / 2,288.0 |

Compiled code is now faster than the interpreter for all three games. Drawing with the book's scalar `words` renderer
costs 1.0-1.2 ms per frame, more than the whole CPU emulation of SML or Metroid II, so a PIE renderer is the next CPU
optimisation. Board and host frame hashes remain identical for all three games after both fixes.

**Display.** The firmware now sends only changed lines, hands the LCD the newest finished frame through a triple
buffer, and starts the SPI clock at 60 MHz. A fully changing screen is redrawn 26.9 / 39.7 / 52.9 times per second at
40 / 60 / 80 MHz (it was 19.8 / 29.8 / 29.8). Status bars above and below the picture show the game, the mode, the
renderer, the emulation core's load, the game's frame rate and the LCD's picture rate.
