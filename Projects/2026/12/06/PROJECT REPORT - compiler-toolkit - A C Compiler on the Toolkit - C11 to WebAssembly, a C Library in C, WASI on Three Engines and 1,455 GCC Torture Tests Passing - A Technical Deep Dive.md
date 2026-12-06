---
title: "A C compiler on the toolkit: ctk-c phases C1 and C2 — C11 to WebAssembly, a C library written in C, WASI on three engines, and 1,455 GCC torture tests passing"
aliases:
  - CTK-008 C1 and C2
  - ctk-c
  - apps/c, the C compiler
tags: [project, compilers, c, webassembly, wasi, libc, typescript]
type: project
status: active
created: 2026-12-06
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk-008/c
package: "@go-go-golems/ctk-c (private, apps/c)"
tickets: [CTK-008]
source_revision: 088134c
code_revisions: [2447378, 062860a, fa4e363, d32383a, ebf3a09, f690534, 4e3311d, b327fd4, 5d7aaa8, 8f0b862, 12f446c, 333fe1f, 998735b, f920b99, c584d93, a83a8c1]
related:
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 4 - An RV32 Backend on the ESP32-P4 - i64 Pairs, Soft-Float f64, Pinned-Register Bounds Checks, a Firmware Loader and 1.25 Times Native Against WAMR's 1.60 - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - Wasm Phase 5 - Faster RV32 Code - Check Passes on 32 Bits, Hoisted Constants, a List Scheduler, Inlined Recursion, a Recalibrated Model and 1.07 Times Native - A Technical Deep Dive]]"
  - "[[PROJECT REPORT - compiler-toolkit - The Toolkit in TypeScript - An IR as a Type, the Same JavaScript Underneath, and a Monorepo for Its Compilers - A Technical Deep Dive]]"
---

# A C compiler on the toolkit: ctk-c, phases C1 and C2

Ticket CTK-008 builds ctk-c, a compiler for C11 written in TypeScript on `@go-go-golems/compiler-toolkit`. ctk-c does not produce machine code. It produces WebAssembly modules, and everything that happens to a module afterwards already existed in the same repository: the decoder and validator, the reference interpreter and the x86-64 backend of ticket CTK-006, whose phases are described in the reports from [[PROJECT REPORT - compiler-toolkit - Wasm Phase 0 - Thirteen Benchmarks, Four Engines and What wazero's amd64 Code Pays For - A Technical Deep Dive|phase 0]] to [[PROJECT REPORT - compiler-toolkit - Wasm Phase 5 - Faster RV32 Code - Check Passes on 32 Bits, Hoisted Constants, a List Scheduler, Inlined Recursion, a Recalibrated Model and 1.07 Times Native - A Technical Deep Dive|phase 5]]. A C program compiled by ctk-c therefore runs on our own WebAssembly compiler, and also on outside engines such as wazero.

The user asked for the compiler as an overnight stretch goal: "oince all  of this is done, implement a C compiler to the best of your abilitiesm as a separate branch.ticket/etc... stretch goal". A coordinating agent split the work into phases and gave each to its own agent. Phase C1 built the language: a preprocessor, a parser, a type checker and a code generator for one freestanding file. Phase C2 built what a hosted C program needs: a C library written in C and compiled by ctk-c itself, a linker for programs of several files, WASI, and three engines that run the result. C2 also ran two outside test corpora. The ticket's documents were created at 23:35 on 5 December. The last C2 commit is from 03:44 on 6 December, and the coordinator's verification was committed at 04:25. A third phase, C3, has started and is not covered here.

> [!summary]
> - **C11 compiles to WebAssembly modules that three engines run alike.** Freestanding or hosted, one file or several, with K&R definitions, GNU statement expressions, `typeof`, GCC's builtins and `goto` anywhere. A program with `main` becomes a WASI command. apps/wasm's interpreter, apps/wasm's x86-64 backend and wazero v1.9.0 give the same stdout, stderr and exit code for every test program.
> - **The ABI follows clang's wasm32 conventions, with six documented differences.** Data starts at address 1024 and is followed by a 64 KiB stack in linear memory. Address-taken locals live in frames on that stack, structs are passed by pointer and returned through a hidden pointer, and variadic arguments go in a buffer. `long double` is `double`, which is the difference a stress program against glibc shows.
> - **The C library is about 3,700 lines of C, measured against glibc.** printf formats every double exactly, using multi-word integers. strtod rounds correctly. malloc uses boundary tags and segregated free lists and grows memory. The math functions were measured on 4,000 arguments each: ten are under 0.7 ulp, and the worst, asin, is 2.8 ulp.
> - **Conformance is measured and every failure is explained.** c-testsuite passes 216, 217 and 217 of 220 programs on the three engines. Of the 1,701 GCC torture execution tests, 57 do not apply to this target, 1,461 compile and 1,455 pass. The corpora found about a dozen wrong-code bugs, among them a register-allocator bug in the shared WebAssembly backend; all were fixed with regression tests.

Section 1 explains what WebAssembly gives a C compiler and what it lacks. Section 2 derives the ABI from those facts. Section 3 follows one C function through every stage of the compiler, with real output, and section 4 shows how C's control flow, including `goto`, is expressed without a `goto` instruction. Sections 5 to 7 cover the C library, linking and WASI. Sections 8 to 10 cover testing, the bugs found and the benchmark counts, and section 11 lists what remains.

## 1. What WebAssembly gives a C compiler, and what it does not

### 1.1 The decision to target WebAssembly

The coordinator's first decision was the target. A C compiler on the toolkit could have produced the SSA intermediate representation of apps/wasm directly, skipping WebAssembly, and handed it to the x86-64 and RV32 backends. The design document rejects that, for three reasons:

- **Everything downstream of a module exists and is tested.** apps/wasm's front end, interpreter and x86-64 backend pass the WebAssembly specification test suite, with 18,830 commands for version 1.0 and 27,343 for version 2.0 without SIMD ([[PROJECT REPORT - compiler-toolkit - Wasm Phase 1 - A WebAssembly Front End with Exact Semantics, SSA on Block Parameters and the Spec Suite on an IR Interpreter - A Technical Deep Dive|phase 1]], [[PROJECT REPORT - compiler-toolkit - Wasm Phase 2 - An x86-64 Backend on the Toolkit - Register Allocation over Block Parameters, a Guard-Region Runtime, and 1.25 Times Native - A Technical Deep Dive|phase 2]]).
- **A module can be checked independently.** apps/wasm's validator, the interpreter, outside engines and clang compiling the same source each give a check that does not depend on ctk-c's own reasoning.
- **wasm32's data model is RV32's.** Both have 32-bit `int`, `long` and pointers, so a C program sees the same sizes on the microcontroller target that the RV32 backend serves.

The compiler stops at a well-defined, checkable interface: a module that must decode, validate and run.

### 1.2 The parts of a module

A C programmer who has not written for WebAssembly needs seven of its concepts. The rest of this report uses them without further explanation.

- **Value types.** A WebAssembly function computes with four types of values: `i32` and `i64` (integers whose signedness is decided by each instruction, not by the type), and `f32` and `f64` (IEEE floats). There are no aggregate values: a struct cannot be a WebAssembly value.
- **Locals and the operand stack.** Each function has numbered **locals**, its parameters followed by declared variables, each holding one value. Instructions take their operands from an implicit stack and push their results onto it. `local.get 3` pushes local 3 and `i32.add` pops two values and pushes their sum. Locals have no addresses: no instruction yields a pointer to a local.
- **Linear memory.** A module has one array of bytes, its **linear memory**, sized in pages of 64 KiB and grown by the `memory.grow` instruction. Loads and stores address it with an `i32` offset (in wasm32), and the memory is little-endian. A C pointer is such an offset.
- **Globals.** Module-level variables, mutable or not, each holding one value. They also have no addresses.
- **The table.** An array of function references. `call_indirect` takes an index into it, checks at run time that the function there has the expected type, and calls it. A function pointer in C must become a table index, because there is no other way to name a function at run time.
- **Imports and exports.** A module names what it needs from its host (functions, by a module name and a field name) and what it offers (its memory, globals and functions, by name).
- **Structured control.** WebAssembly has no jump to an arbitrary address. It has `block`, `loop` and `if`, which nest, and branches `br`, `br_if` and `br_table` that name an enclosing construct by its depth. A branch to a `block` leaves it, continuing after its `end`, while a branch to a `loop` goes back to its start. There is no `goto`.

An execution error, such as an out-of-bounds access, a division by zero, `unreachable`, or a `call_indirect` of the wrong type, is a **trap**: execution stops and the host is told.

### 1.3 What follows for C

Each concept has a consequence for the compiler, and the rest of the design follows from them:

| C needs | WebAssembly provides | ctk-c's answer |
|---|---|---|
| addressable local variables (`&x`) | locals without addresses | address-taken locals live in a frame in linear memory (section 2.3) |
| structs and arrays as objects | four scalar value types | aggregates always live in memory and are handled by address (2.4) |
| a call stack for frames | an internal call stack the program cannot address | a second stack in linear memory, with its pointer in a global (2.3) |
| function pointers | the table and `call_indirect` | a function pointer is a table index (2.6) |
| variadic arguments | a fixed signature per function type | one extra parameter pointing at a buffer of arguments (2.5) |
| `goto`, `switch` with fallthrough | nested blocks and loops | rotated loops, a `br_table` into nested blocks, a dispatch loop for `goto` (section 4) |
| I/O, arguments, exit | nothing but imports | WASI preview1 functions imported by the C library (section 7) |
| `setjmp`/`longjmp` | no way to unwind the internal stack (without the exception-handling proposal) | refused (5.7) |

## 2. The ABI

An **ABI** (application binary interface) fixes how a compiler represents a program's data and calls: the sizes and alignments of types, where variables live, and how arguments and results pass between functions. ctk-c follows clang's wasm32 conventions wherever that costs nothing. C1's agent probed them with clang 18 and rust-lld on a small file before writing any code. Following clang lets the same source behave the same under both compilers, which is what makes clang usable as a test oracle (section 8).

### 2.1 The data model: ILP32, signed `char`, `long double` as `double`

wasm32 addresses memory with `i32`, so pointers are 32 bits. Together with 32-bit `int` and `long`, that is the data model called **ILP32**:

| C type | size, alignment | WebAssembly type |
|---|---|---|
| `_Bool`, `char` (signed), `signed char`, `unsigned char` | 1, 1 | `i32`, kept normalized |
| `short`, `unsigned short` | 2, 2 | `i32`, kept normalized |
| `int`, `unsigned`, `long`, `unsigned long`, enums | 4, 4 | `i32` |
| `long long`, `unsigned long long` | 8, 8 | `i64` |
| `float` | 4, 4 | `f32` |
| `double`, `long double` | 8, 8 | `f64` |
| pointers, function pointers | 4, 4 | `i32` (a function pointer is a table index) |
| arrays, structs, unions | by layout | none: they live in memory |

`char` is signed, as in clang's wasm32 target (`limits.h`: "wasm32: char is signed"). A value of an 8- or 16-bit type held in an `i32` is always **normalized**: sign-extended for a signed type and zero-extended for an unsigned one. A `signed char` is read with `i32.load8_s` and an `unsigned short` with `i32.load16_u`, so the upper bits are always right and most conversions between narrow types are free. C1's diary names `convert()` in `codegen.ts` as the place where this invariant must hold.

`long double` is `double`: 8 bytes, where clang's wasm32 `long double` has 16. The predefined `__LDBL_*__` macros and `float.h` say so. The sources record the choice and its cost but not the reason. The following reading is mine. C11 requires only that every `double` value be a `long double` value, so equal types conform. WebAssembly has no floating-point type wider than `f64`, so clang's 16-byte type is computed by library routines in software. Making `long double` a `double` spares ctk-c's own library those routines. The cost is limited to linking: an object compiled by ctk-c and one compiled by clang disagree on the size, which matters only if they are linked together, and ctk-c never does that. The coordinator's libc stress program found it as the one line that differs from glibc on x86-64: `sizeof(long double)` is 8 on wasm32 and 16 there.

Struct and union layout follows the SysV/Itanium rules that clang uses on wasm32, including bit-fields. A bit-field goes into the current storage unit of its declared type if it does not straddle a boundary of that type's size, a zero-width bit-field aligns to its type, and unnamed bit-fields do not affect the struct's alignment. Flexible array members are supported.

### 2.2 Linear memory: 1024, the data, the stack, `__heap_base`

The memory of every module ctk-c produces has the same layout, computed in `ModuleGen.run` (`codegen.ts`):

```text
 0          1024                                  dataEnd   ↑16      stackTop
 ├──────────┼───────────┬──────────────┬──────────┼─────────┬────────────────────────┼──────────────────────▶
 │ unused   │ strings   │ initialized  │ zero-    │ (pad)   │ stack, 64 KiB,         │ heap (malloc), grows
 │ (reads   │           │ globals      │ initial- │         │ grows down from        │ with memory.grow
 │ of NULL) │           │              │ ized     │         │ stackTop               │
                                                             __stack_pointer = stackTop = __heap_base
```

- **Addresses 0 to 1023 are unused**, as with clang, so a read through a null pointer reads zeros rather than data. Static data starts at `DATA_BASE = 1024`.
- **Data is placed in three groups**: string literals, then globals with a non-zero initializer, then zero-initialized globals, each aligned to its type. Only the non-zero bytes are written into data segments, one segment per contiguous run, with runs of more than 16 zero bytes skipped, since memory starts zeroed. Addresses in initializers (`&g + k`, `"str"`, `&f`) are resolved after layout, when every address and table index is known.
- **The stack** is 64 KiB (`STACK_SIZE`, `--stack-size N` changes it). It starts at `dataEnd` rounded up to 16 and grows down from its top, `stackTop`.
- **`__stack_pointer`** is global 0, a mutable `i32` initialized to `stackTop`.
- **`__heap_base`** is the address where the heap starts, which is also `stackTop`. It is exported as an immutable global, as wasm-ld does, and the C library refers to it as a symbol whose address the linker defines (`extern unsigned char __heap_base[]` in `malloc.c`). A second linker-defined symbol, `__data_end`, is `dataEnd`.
- **The memory's initial size** covers everything up to `stackTop`: `ceil(stackTop / 65536)` pages. The heap starts at `__heap_base`, uses what is left of the initial memory, and grows with `memory.grow` (section 5.2).

A module with no data shows the arithmetic. The running example of section 3 has none, so `stackTop` is 1024 + 65,536 = 66,560, and its module begins:

```wasm
(memory 2)
(global (;0;) (mut i32) (i32.const 66560))      ;; __stack_pointer
(global (;1;) i32 (i32.const 66560))            ;; __heap_base
(export "memory" (memory 0))
(export "__heap_base" (global 1))
```

These are the numbers C1's probe found for clang and rust-lld: `__stack_pointer` = 66,560, `__data_end` = 1024, `__heap_base` = 66,560, and two pages of memory.

### 2.3 Locals, frames and the stack in linear memory

A C variable can live in two places. A scalar local or parameter whose address is never taken becomes a WebAssembly local. That is the cheap place: apps/wasm's translator turns locals into SSA values, and its backend keeps them in registers. Every other variable lives in linear memory:

- arrays, structs and unions, because WebAssembly has no aggregate values;
- scalars whose address is taken (`&x`), because a pointer is an offset into linear memory and a WebAssembly local has none;
- compound literals and the buffers of calls (struct copies, struct results, variadic arguments, below).

Sema marks every local whose address is taken (the `addrTaken` flag), and that flag decides the storage. Such variables need a stack in linear memory, separate from WebAssembly's own call stack, which the program cannot address. This second stack is often called the **shadow stack**. Its top is held in `__stack_pointer`. A function that needs memory for its variables reserves a **frame** on it. Its prologue reads `__stack_pointer` into a local, subtracts the frame size (rounded to 16) and stores the result back, so the new value is both the stack's new top and the frame's base. A local `$fp` holds that base, and every frame variable is at a fixed offset from it. Before each `return`, the epilogue restores the saved value. An address-taken parameter arrives as a WebAssembly parameter and is copied into the frame on entry.

The second example file of this report shows a frame. `t` has its address taken, `r` is a struct, and the call of `sum` is variadic:

```c
struct pt { int x, y; };
void fill(int *p);
int sum(int n, ...);

__attribute__((export_name("demo")))
struct pt demo(int a) {
  int t;
  fill(&t);
  struct pt r = { a + t, sum(3, a, 2.5, 7LL) };
  return r;
}
```

`ctk-c abi.c -nostdlib --wat` prints, for the function and its imports:

```wasm
(import "env" "fill" (func (type 0)))           ;; (param i32)
(import "env" "sum" (func (type 1)))            ;; (param i32 i32) (result i32)
(func $demo (;2;) (param $0 i32) (param $1 i32) ;; $0: where the result goes (sret); $1: a
  (local i32 i32)                               ;; 2: $fp, 3: the saved stack pointer
  global.get 0
  local.tee 3                                   ;; save __stack_pointer
  i32.const 48
  i32.sub
  local.tee 2                                   ;; $fp = old - 48
  global.set 0                                  ;; __stack_pointer = $fp
  local.get 2
  call 0                                        ;; fill(&t): t is at $fp + 0
  local.get 2
  local.get 1
  local.get 2
  i32.load align=4                              ;; t
  i32.add
  i32.store offset=4 align=4                    ;; r.x = a + t: r is at $fp + 4
  local.get 2
  i32.const 3
  local.get 2
  local.get 1
  i32.store offset=16 align=4                   ;; variadic buffer at $fp + 16: a
  local.get 2
  f64.const 2.5
  f64.store offset=24 align=8                   ;; 2.5 at +24 (aligned to 8)
  local.get 2
  i64.const 7
  i64.store offset=32 align=8                   ;; 7LL at +32
  local.get 2
  i32.const 16
  i32.add
  call 1                                        ;; sum(3, $fp + 16)
  i32.store offset=8 align=4                    ;; r.y
  local.get 0
  local.get 2
  i32.const 4
  i32.add
  i32.const 8
  memory.copy                                   ;; *sret = r
  local.get 3
  global.set 0                                  ;; epilogue
  return
  local.get 3
  global.set 0                                  ;; the end-of-body restore, unreachable after the return
)
```

The frame holds `t` (4 bytes at offset 0), `r` (8 bytes at 4) and the variadic buffer (24 bytes at 16, aligned to 16). That is 40 bytes, rounded to 48. A function with no frame variables has no prologue at all. The running example of section 3 is one.

The epilogue is not a branch to a common exit. `emit.ts` puts the restore before each `return` instruction when the function has a frame, and a `void` function also restores at the end of its body. When a `void` function ends in an explicit `return`, the second restore follows it and is unreachable, as above. It is valid WebAssembly, since code after `return` is type-checked against an unconstrained stack, but it is dead code. The design document gives the reason for restoring before each `return` rather than branching to a common exit: no extra local and no extra block. C1's diary adds that rewriting the `return` nodes of the tree after the fact had mixed builders.

### 2.4 Calls: scalars as parameters, structs by pointer, results through `sret`

Scalars pass as WebAssembly parameters and results of their own type. Aggregates cannot, so:

- **A struct argument** is copied by the caller into a slot of its own frame, and the callee receives the slot's address. The callee uses the copy in place, without copying again. Because the caller made the copy, a callee that modifies its parameter cannot change the caller's object.
- **A struct result** is written through a hidden first parameter, called **sret** (structure return), which the caller sets to a slot in its frame. Such a function has no WebAssembly result. In `demo` above, `$0` is the sret pointer and `return r` is a `memory.copy` of 8 bytes to it.

The signature of every C function type is computed in one place, `ModuleGen.sig`:

```ts
sig(ft) {
  const params = [];
  if (ft.ret.k === 'struct') params.push('i32');          // sret, first
  for (const p of ft.params) params.push(wt(p));           // a struct parameter is an i32 pointer
  if (ft.variadic) params.push('i32');                     // the variadic buffer, last
  const results = ft.ret.k === 'void' || ft.ret.k === 'struct' ? [] : [wt(ft.ret)];
  return { params, results };
}
```

C1's probe showed one difference from clang. `struct S mk(int x, struct S s, struct T t, double d, ...)`, with `struct T` holding a single `int`, became `[i32 i32 i32 i32 f64 i32] -> []` under clang: sret first, `struct S` by pointer, `struct T` as a plain `i32`, and the variadic pointer last. ctk-c passes every struct by pointer, including one with a single scalar. Struct copies use the bulk-memory instructions `memory.copy` and `memory.fill`, where clang, whose default "generic" CPU does not enable bulk memory, calls `memcpy` and `memset`.

### 2.5 Variadic functions: a buffer in the caller's frame

A variadic function has one more parameter than its named ones, the last: an `i32` pointer to a buffer in the caller's frame. The caller stores each variadic argument there after the default argument promotions (`float` to `double`, small integers to `int`). Each argument goes at the next offset aligned to its alignment, which is at least 4 and at most 16. A scalar slot is at least 4 bytes long, and a struct is copied into the buffer by value. In `demo`, `a` is at +16, `2.5` at +24 and `7LL` at +32. A call with no variadic arguments passes 0.

In the callee, `va_list` is a `char *`. `va_start` sets it to the buffer pointer. `va_arg(ap, T)` aligns it up to T's slot alignment, takes the value at that address (for a struct, the address itself), and advances it by T's slot size: its size, at least 4, rounded up to 4 for a struct. Caller and callee must agree on every slot, and two of the bugs C2 found were disagreements (section 9).

Two choices here differ from clang. Clang's wasm32 ABI passes a variadic struct (one that is neither empty nor a single element) as a pointer to a copy, where ctk-c copies the struct into the buffer. And C2 capped the slot alignment at 16, the buffer's own alignment, after a 32-aligned struct exposed a disagreement (GCC torture test pr92904). Both matter only when a variadic function compiled by one compiler receives a struct from a caller compiled by the other.

### 2.6 Function pointers: indices into the table

A function pointer is an index into the module's one table of `funcref`. Index 0 is never used, so a null function pointer is 0. Every function whose address is taken gets an index from 1, in the order of function indices, and an active element segment fills the table at instantiation. An indirect call is `call_indirect` with the type index of the pointer's function type.

That instruction checks the callee's type at run time. A C program that calls a function through a pointer of another type therefore traps, where native code usually runs: GCC torture test pr67037 calls `static long f()` through `long (*)()` with one argument and fails with `wasm trap: indirect call type mismatch` (section 8.5).

A module that takes no function's address can still contain `call_indirect`, for instance through the C library's `exit`, which calls the `atexit` handlers through pointers. Such a module needs a table even if it is empty. The first version made a table only for functions whose address was taken, and the module failed validation with `unknown table 0`. That was one of the library-test bugs of C2 (section 9).

### 2.7 Imports, exports, `main` and `_start`

- **Imports.** A function that is declared, reached and not defined becomes an import, from module `env` under its own name, as with `wasm-ld --allow-undefined`. `__attribute__((import_module("m"), import_name("n")))` names the import explicitly; the C library declares every WASI function that way. In a hosted program, an undefined function without `import_module` is an error (`undefined reference to 'f'`).
- **Exports.** `memory`, `__heap_base`, and every function with `__attribute__((visibility("default")))` or `__attribute__((export_name("x")))`. A freestanding module (`-nostdlib`) also exports `main`. A WASI command exports `_start`, which the C library's `crt1.c` defines (section 7).
- **Only what is reached is generated.** Codegen walks from the exported functions (and `_start`) and generates only the functions, globals and strings it reaches. A program that never calls `printf` contains none of it, and a module imports only the WASI functions its program reaches.
- **`main` keeps its name.** Clang renames it on wasm32: `main(int, char **)` becomes `__main_argc_argv`, and `main(void)` becomes `__main_void` with an `__original_main`. ctk-c leaves it alone. C2 needed the difference when it compiled its library with clang (section 5.8).

### 2.8 The deviations from clang, in one table

| ctk-c | clang (wasm32) | when it matters |
|---|---|---|
| `long double` is `double` (8 bytes) | 128 bits, 16 bytes | linking objects of both; `sizeof` |
| a struct of one scalar passes by pointer | as the scalar | linking objects of both |
| a struct through `...` is copied into the buffer | a pointer to a copy | variadic calls across compilers |
| `main` keeps its name | `__main_argc_argv`, `__main_void` | a start routine that calls `main` |
| float-to-int conversion is the saturating `trunc_sat` | a range check, then `trunc`, else `INT_MIN` | only for out-of-range values, which C leaves undefined |
| struct copies are `memory.copy`/`memory.fill` | calls of `memcpy`/`memset` | an engine without bulk memory |

None of these changes what a correct C program computes when it is compiled by ctk-c alone. The first three would matter only if objects of the two compilers were linked together, which never happens here.

## 3. The pipeline: one function through every stage

ctk-c's stages are the classical ones. Each can print its output, so the whole pipeline can be inspected on one function:

```mermaid
flowchart LR
  src["C text"] --> lex["lexer<br/>lex.ts"]
  lex --> pp["preprocessor<br/>pp.ts"]
  pp --> parse["parser<br/>parse.ts → AST"]
  parse --> sema["sema<br/>sema.ts → typed AST"]
  sema --> link["linker<br/>link.ts (C2)"]
  link --> cg["codegen<br/>codegen.ts → wasm trees"]
  cg --> opt["fold, peep,<br/>combine-stores, inline<br/>opt.ts, inline.ts"]
  opt --> emit["emission<br/>emit.ts → instruction lists"]
  emit --> enc["encoder<br/>encode.ts → bytes"]
  enc --> eng["apps/wasm: decode, validate,<br/>interpret or compile;<br/>wazero"]
  style cg fill:#eef
  style opt fill:#eef
  style eng fill:#efe
```

| Stage | File | Printed by |
|---|---|---|
| lexing and preprocessing | `lex.ts`, `pp.ts` | `--tokens`, `-E` |
| parsing | `parse.ts`, `ast.ts` | `--ast` |
| types, layouts, conversions, initializers | `types.ts`, `sema.ts`, `tast.ts` | `--typed` |
| linking (several units) | `link.ts` | |
| code generation | `codegen.ts`, `wir.ts` | `--wir -O0` |
| folding, peepholes, inlining | `opt.ts`, `inline.ts` | `--wir` |
| linearization | `emit.ts` | `--wat`, `--trace` |
| the binary | `encode.ts` | `-o file.wasm` |

At 088134c, `apps/c/src` holds 8,864 lines of TypeScript. The largest files are `sema.ts` (1,943), `codegen.ts` (1,782), `parse.ts` (1,150) and `pp.ts` (1,069). The compiler core, `src/index.ts` and everything it imports, uses no Node APIs: files reach it through a resolver the host passes in, so that it can later run under QuickJS. The command line and the tests use Node.

The running example is a sum of squares over an array of `short`, with a macro:

```c
#define SQUARE(x) ((x) * (x))

__attribute__((export_name("sum_squares")))
int sum_squares(const short *a, int n) {
  int s = 0;
  for (int i = 0; i < n; i++)
    s += SQUARE(a[i]);
  return s;
}
```

Every output below was produced by ctk-c at 088134c with `-nostdlib`. The worktree has no `node_modules`, so the compiler ran from a copy exported with `git archive` (CTK-006 `scripts/17-ctk-c-scratch.sh`). Paths are shortened to the file name.

### 3.1 Tokens and the preprocessor

The lexer turns text into **preprocessing tokens** (C11 6.4): identifiers, pp-numbers, character constants, string literals, punctuators and other characters. Each token records its file, line and column, whether whitespace precedes it and whether it starts a line. Line splices and comments disappear in the lexer. Keywords are not distinguished yet, because at this stage `int` is an identifier like any other. `--tokens` prints the tokens after preprocessing, and line 7 shows the macro's expansion:

```text
sumsq.c:7:5	id	s
sumsq.c:7:7	punct	+=
sumsq.c:7:10	punct	(
sumsq.c:7:10	punct	(
sumsq.c:7:10	id	a
sumsq.c:7:10	punct	[
sumsq.c:7:10	id	i
sumsq.c:7:10	punct	]
sumsq.c:7:10	punct	)
sumsq.c:7:10	punct	*
  …                                 (the second (a[i]) and the closing parenthesis, all at 7:10)
sumsq.c:7:22	punct	;
```

Every token of the expansion carries the position of the macro invocation, 7:10, so a diagnostic about any of them points at the invocation. `-E` prints the same tokens as text:

```c
# 3 "sumsq.c"
__attribute__((export_name("sum_squares")))
int sum_squares(const short *a, int n) {
int s = 0;
for (int i = 0; i < n; i++)
s += ((a[i]) * (a[i]));
return s;
}
```

The preprocessor implements all of C11 6.10. The part that is easy to get wrong is rescanning. After a macro is replaced, the result is scanned again for further macros, and a macro must not expand inside its own expansion, even indirectly. ctk-c uses **hide sets**, Prosser's formulation of the rule. Each token carries the set of macro names whose expansion produced it, and a name in a token's hide set is not expanded again. Arguments are expanded in isolation before substitution, except next to `#` and `##`, and an empty argument next to `##` becomes a placemarker. `#if` evaluates in 64-bit arithmetic, signed or unsigned by the usual rules. The test suite checks the standard's own macro examples (6.10.3.5, examples 3, 4, 5 and 7) token for token. GNU's `, ## __VA_ARGS__`, `__COUNTER__`, `__has_include`, `#pragma push_macro`/`pop_macro` (added in C2 for c-testsuite's 00206) and clang's predefined macros for wasm32 (`__SIZE_TYPE__`, `__INT64_TYPE__`, `__FLT_MAX__` and so on) are there too, so headers written for clang work.

### 3.2 The syntax tree

The parser is recursive descent, with precedence climbing for binary operators. The one point where C's grammar depends on context is whether an identifier names a type: `T * x;` declares `x` when `T` is a typedef and multiplies otherwise. The parser tracks this in a scope stack that records, for each ordinary identifier declared, whether it is a typedef. Declarators are kept as written, as a name and a list of parts from the name outward. `int (*f[3])(void)` is "array of 3, pointer, function", and sema folds that list into a type.

`--ast` prints JSON. The `for` statement of the example, with positions removed and the declaration of `i` abridged:

```json
{"k": "for",
 "init": {"k": "decl", "decls": [{"decl": {"name": "i", "parts": []},
                                   "init": {"k": "expr", "e": {"k": "int", "value": "0", "text": "0"}}}]},
 "cond": {"k": "binary", "op": "<", "l": {"k": "ident", "name": "i"}, "r": {"k": "ident", "name": "n"}},
 "step": {"k": "postfix", "op": "++", "e": {"k": "ident", "name": "i"}},
 "body": {"k": "expr", "e": {"k": "assign", "op": "+=", "l": {"k": "ident", "name": "s"},
          "r": {"k": "binary", "op": "*",
                "l": {"k": "index", "a": {"k": "ident", "name": "a"}, "i": {"k": "ident", "name": "i"}},
                "r": {"k": "index", "a": {"k": "ident", "name": "a"}, "i": {"k": "ident", "name": "i"}}}}}}
```

The tree is purely syntactic. `a[i]` is an `index` node, the identifiers are names, and nothing has a type yet.

### 3.3 Sema: the typed tree

Semantic analysis walks the syntax tree once, in order, with scopes for ordinary identifiers, tags and labels. It resolves each identifier to a symbol, gives every expression a C type, and makes every implicit conversion an explicit node. It also evaluates constant expressions, computes struct layouts, and flattens every initializer into a list of (byte offset, type, expression) items. That list is what both the data segments and the code for local initializers are made from. It reports constraint violations with a position (`file:line:col: error: …`). Finally it records, per function, whether it contains `goto` or a `switch` whose `case` labels are nested in other statements, which decides the control-flow scheme of section 4.

The loop body of the example, printed from `--typed` as an outline (CTK-006 `scripts/19-ctk-c-typed-outline.py`):

```text
expr
  opassign : int op='+'
    var : int sym='s'
    bin : int op='*'
      cast : int                                    ← the integer promotion of short
        rval : short                                ← the lvalue *(…) read as a value
          deref : short
            ptradd : short * size=2                 ← a[i] is *(a + i), scaled by sizeof(short)
              rval : short *
                var : short * sym='a'
              cast : long                           ← the index converted to long (ptrdiff_t)
                rval : int
                  var : int sym='i'
      cast : int
        rval : short
          …                                         (the second a[i], the same subtree)
    (computed in int)
```

Everything C leaves implicit is now a node. `a[i]` became `*(a + i)`, the addition knows its element size, and reading an lvalue is an explicit `rval`. The two `short` values are promoted to `int` before the multiplication by explicit `cast` nodes, and the index is converted to `long`, which is the type of `ptrdiff_t` on ILP32. Array-to-pointer and function-to-pointer decay are explicit too (`decay`).

The parameter's type prints as `short *`, not `const short *`. Qualifiers are not part of ctk-c's types: the parser records them, and sema drops them. The one place constness survives is a symbol's `readonly` flag, which makes assigning to a `const` object an error. This is the gap behind c-testsuite's one wrong output (section 8.4).

### 3.4 Code generation: the wasm tree IR

Code generation turns each typed function into one tree in `wtree`, a toolkit IR defined in `wir.ts`. Its ops are WebAssembly instructions, named as WebAssembly names them (`i32.add`, `f64.load`, `local.tee`), with their immediates as attributes. It has no basic blocks. In the toolkit's terms it is a "free expression": a function is one expression graph whose root is a `seq` of statements, and structured control (`blk`, `loop`, `if`, `br`, `br_if`, `br_table`, `return`) is part of the tree. A branch names its target by a label id, not by a depth, and emission computes the depths later.

Every numeric op carries an `eval` taken from apps/wasm's own semantics (`numeric.ts`: `i64` as a JavaScript BigInt, floats as bit patterns, traps as exceptions). These are the same tables the reference interpreter uses, which makes constant folding exact. Ops that are not pure (memory, locals, globals, calls, control) declare an `effect`. WebAssembly's `block` is the op `blk`, because the toolkit's builders already have a `block` method, which makes CFG blocks.

Before generating each C expression or statement, codegen calls `b.loc('file:line:col', '<source line>')`, so every node records where it came from. `--wir -O0` prints the tree before any pass:

```lisp
(blk label=0
  (br_if label=0
    (i32.eqz
      (i32.lt_s (local.get local=3) (local.get local=1))))
  (loop label=1
    (local.set local=2
      (i32.add
        (local.get local=2)
        (i32.mul
          (i32.load16_s offset=0 align=1
            (i32.add
              (local.get local=0)
              (i32.mul (local.get local=3) (i32.const 2))))
          (i32.load16_s offset=0 align=1
            (i32.add
              (local.get local=0)
              (i32.mul (local.get local=3) (i32.const 2)))))))
    (local.set local=3
      (i32.add (local.get local=3) (i32.const 1)))
    (br_if label=1
      (i32.lt_s (local.get local=3) (local.get local=1)))))
```

Locals 0 and 1 are the parameters `a` and `n`, and 2 and 3 are `s` and `i`, all WebAssembly locals because nothing takes their address. The loop is **rotated**: the test sits at the bottom of the loop as a `br_if` back to its start, and a copy of the test, negated, guards the entry. Section 4.1 explains why. The `short` load is `i32.load16_s`, so the value is normalized when it arrives, and the promotion to `int` costs nothing. `align=1` is the base-2 logarithm of the alignment, as in the binary format. The text format prints `align=2`, in bytes. The conversion of `i` to `long` vanished because both types are `i32`.

An lvalue is described, not generated, until it is used. It is a WebAssembly local, memory as a base node plus a constant offset, or a bit-field (an address, a bit offset and a width). So `p->a.b[3]` becomes one load with a constant offset when the index is constant, and a store into a bit-field becomes a read-modify-write.

### 3.5 The passes

`opt.ts` runs three passes to a fixed point (at most 20 rounds) on each tree, then inlines and runs them again:

- **`fold`** evaluates an op whose operands are all constants with the op's own `eval` and replaces it by the constant of the result type, unless the evaluation traps, as a division by zero does. The toolkit's standard fold assumes one constant op with one attribute, and WebAssembly has four typed constants, so this is a dozen-line `.each` pass of its own.
- **`peep`** is a toolkit rule set. It covers identities (`x + 0`, `x * 1`), reassociation of constant additions, multiplication and unsigned division and remainder by powers of two, and an `eqz` of a comparison turned into the inverted comparison. It also forms rotates (`x << k | x >> (32 - k)` becomes `rotl`), turns cheap conditional expressions into `select`, moves constants to the right of commutative operators, and drops masks under byte and halfword stores. It combines four byte loads assembled little-endian into one unaligned `i32.load`, and folds address arithmetic into the offset of a load or store.
- **`combine-stores`** turns four adjacent byte stores of `v`, `v >> 8`, `v >> 16` and `v >> 24` into one unaligned `i32.store`, when neither the address nor `v` reads memory.
- **`inline`** (`inline.ts`) inlines small straight-line leaf functions into their callers. Such a function has no frame, no calls, no loops, no branches except `if` and no writes to globals, and consists of a few statements and `return E`, at most 60 nodes. Then it removes functions nothing reaches. Its purpose is `static inline` helpers such as chacha20's `rotl` and `load32_le`. Once one is inlined, the rotate rule sees `x << 16 | x >> 16` with a constant shift.

On the example, two rules fired. `i32.eqz(i32.lt_s(i, n))` became `i32.ge_s(i, n)` (rule `eqz-cmp`), and `i32.mul(i, 2)` became `i32.shl(i, 1)` (rule `mul-pow2`). The rest of `--wir` is unchanged:

```lisp
(br_if label=0
  (i32.ge_s (local.get local=3) (local.get local=1)))
…
          (i32.load16_s offset=0 align=1
            (i32.add
              (local.get local=0)
              (i32.shl (local.get local=3) (i32.const 1))))
```

The tree still loads `a[i]` twice, because the macro duplicated it and no pass removes common subexpressions. The README lists that as a known gap: the optimizer has no common subexpression elimination, no loop-invariant code motion, no unrolling and no promotion of address-taken scalars to locals, and leaves the rest to the engine. Whether apps/wasm's backend, which works on the module in SSA form, merges the two loads is not checked here.

Two of the rules depend on details of WebAssembly's semantics. The rotate rule is exact for every `k` because WebAssembly takes shift counts modulo the width. The offset-folding rule moves a constant `c ≥ 0` from `i32.load(i32.add(x, c))` into the load's offset field, and its comment explains why a negative `c` cannot move: WebAssembly computes the effective address `x + offset` without wrapping. The following is my inference, not the sources'. The same fact means that a fold with `c ≥ 0` changes behaviour when `x + c` wraps past 2³²: the original reads a small address, and the folded load traps. [[PROJECT REPORT - compiler-toolkit - Wasm Phase 3 - The Optimizer - A Range Analysis, Bounds Checks Hoisted by Loop Versioning, Addresses Folded Without Wrapping, Unrolled Loops and 1.11 Times Native - A Technical Deep Dive|Phase 3]] needed a range analysis to fold such constants into x86 addresses, because a WebAssembly program may rely on wrapping. ctk-c can fold without one, because for C the wrap is not possible in a defined program: pointer arithmetic outside an object is undefined behaviour, and every object of a wasm32 program lies below address 2³².

`combine-stores` has a similar edge, which C1's diary records. If the word straddles the end of memory, the four byte stores write the bytes before the trap, and the one word store writes nothing. That is undefined behaviour in C, and clang makes the same rewrite. The word rewrites also merge byte accesses to `volatile` objects, because `volatile` is not tracked. WebAssembly has no memory-mapped devices, so this matters only for code that relies on access width.

### 3.6 Emission: depths, `local.tee` and provenance

`emit.ts` walks each tree in postorder, with structured ops in prefix (`block`, its children, `end`), and produces apps/wasm's instruction lists. It keeps a stack of open labels and turns each label id into a depth: `br_if label=1` inside `loop label=1` becomes `br_if 0`. It inserts the frame epilogue before each `return`, and it turns `local.set x` directly followed by `local.get x` into `local.tee x`. For every instruction it records the C position of the tree node it came from. For a node a pass created, that is the position of the node it replaced, followed through the toolkit's origin links (`locOf`).

`--trace` prints the module with those positions, writing one only where it changes:

```wasm
(func $sum_squares (;0;) (param $0 i32) (param $1 i32) (result i32)
  (local i32 i32)
  i32.const 0                                    ;; sumsq.c:5:11  int s = 0;
  local.set 2                                    ;; sumsq.c:5:7  int s = 0;
  i32.const 0                                    ;; sumsq.c:6:16  for (int i = 0; i < n; i++)
  local.set 3                                    ;; sumsq.c:6:12  for (int i = 0; i < n; i++)
  block                                          ;; sumsq.c:6:3  for (int i = 0; i < n; i++)
    local.get 3                                  ;; sumsq.c:6:19  for (int i = 0; i < n; i++)
    local.get 1                                  ;; sumsq.c:6:23  for (int i = 0; i < n; i++)
    i32.ge_s                                     ;; sumsq.c:6:3  for (int i = 0; i < n; i++)
    br_if 0
    loop
      local.get 2                                ;; sumsq.c:7:7  s += SQUARE(a[i]);
      local.get 0                                ;; sumsq.c:7:10  s += SQUARE(a[i]);
      local.get 3
      i32.const 1
      i32.shl
      i32.add
      i32.load16_s align=2
      local.get 0
      local.get 3
      i32.const 1
      i32.shl
      i32.add
      i32.load16_s align=2
      i32.mul
      i32.add                                    ;; sumsq.c:7:7  s += SQUARE(a[i]);
      local.set 2
      local.get 3                                ;; sumsq.c:6:27  for (int i = 0; i < n; i++)
      i32.const 1
      i32.add
      local.tee 3
      local.get 1                                ;; sumsq.c:6:23  for (int i = 0; i < n; i++)
      i32.lt_s                                   ;; sumsq.c:6:21  for (int i = 0; i < n; i++)
      br_if 0                                    ;; sumsq.c:6:3  for (int i = 0; i < n; i++)
    end
  end
  local.get 2                                    ;; sumsq.c:8:10  return s;
  return                                         ;; sumsq.c:8:3  return s;
)
```

`i32.ge_s` carries the position of the `for` statement (6:3), not of the comparison. The `ge_s` node was created by the `eqz-cmp` rule, which replaced the `eqz` that codegen had built for the loop's entry test, and its origin is that `eqz`. The `local.tee 3` is the emission rewrite: `i++` stored `i`, and the loop test read it back.

The toolkit's emission machinery did not fit this stage. `tk.lower` lowers one value at a time, operands first. WebAssembly's structured control must be written from the outside in, and branch depths depend on the labels open around the branch, so emission is a plain walk over the tree.

### 3.7 The binary

`encode.ts` writes the binary format: the type, import, function, table, memory, global, export, element, data count, code and data sections, and a custom `name` section with the C function names. The opcode and immediate kind of each mnemonic come from apps/wasm's own opcode table, so the encoder and the decoder cannot disagree, and the test suite checks that decoding the bytes gives the module back. C1's diary notes that the validator caught nothing: the encoder round-tripped on the first try.

The example is 178 bytes. Its code section, from `xxd`, annotated:

```text
0a 46              code section, 70 bytes
01                 one function body
44                 68 bytes
01 02 7f           one group of locals: 2 × i32
41 00 21 02        i32.const 0   local.set 2              s = 0
41 00 21 03        i32.const 0   local.set 3              i = 0
02 40              block (no result)
20 03 20 01 4e     local.get 3   local.get 1   i32.ge_s
0d 00              br_if 0                                 skip the loop
03 40              loop (no result)
20 02              local.get 2
20 00 20 03 41 01 74 6a     local.get 0 local.get 3 i32.const 1 i32.shl i32.add
2e 01 00           i32.load16_s  align 2^1  offset 0
20 00 20 03 41 01 74 6a 2e 01 00                           the second a[i]
6c 6a 21 02        i32.mul   i32.add   local.set 2
20 03 41 01 6a 22 03        local.get 3 i32.const 1 i32.add local.tee 3
20 01 48 0d 00     local.get 1   i32.lt_s   br_if 0
0b 0b              end (loop)   end (block)
20 02 0f 0b        local.get 2   return   end (function)
```

The globals carry the layout of section 2.2. Global 0 is `7f 01 41 80 88 04 0b`: type `i32`, mutable, initialized by `i32.const` with the LEB128 bytes `80 88 04`, which encode 0 + 8·2⁷ + 4·2¹⁴ = 66,560. The memory section is `05 03 01 00 02`: one memory, no maximum, a minimum of two pages.

### 3.8 The toolkit in the compiler

The toolkit carries the middle of the compiler. The front end is plain TypeScript, because the toolkit has no parsing layer:

| Toolkit feature | Where ctk-c uses it |
|---|---|
| `tk.ir`, `.op` with `eval` and `effect` | `wir.ts`: the wasm tree IR, its numeric ops evaluated with apps/wasm's semantics |
| builders of free expressions, `b.loc` | `codegen.ts`: one tree per function, a source position per node |
| `v.apply(pass)`, `tk.seq`, `tk.fixpoint` | `opt.ts`, `optimize` |
| `tk.pass(…).each` | `fold`, `combineStores`, the `--check` passes |
| `tk.rules` (patterns, `.when`, `.to`) | `opt.ts`, the peepholes |
| `replaceWith`, `setAttr`, provenance through origins | `inline.ts`; `emit.ts`, `locOf` |
| `TK_CHECKS=1` | the second run of `npm test` |

The README lists where the toolkit did not fit, besides folding and emission. A pattern variable used twice must bind one value, but in a tree the two `x` of `x << k | x >> (32 - k)` are two equal subtrees, so the rotate rule matches the shape and checks equality in `.when`. A pattern is one op with a fixed list of operands, so combining four adjacent statements of a `seq` is an `.each` pass. And the trees are separate expression graphs with no toolkit module around them, so inlining and pruning are plain code rather than module passes. Neither C1 nor C2 changed the toolkit: no commit from b579168 to 088134c touches `packages/toolkit`.

## 4. Structured control flow without `goto`

WebAssembly's control flow is structured: every branch target is an enclosing `block` (branch forward, to its end) or `loop` (branch back, to its start). Most of C's statements are already structured and map directly. Two constructs need more thought. A `switch` lets cases fall through into each other, and `goto` jumps anywhere in the function, including into the middle of a loop.

### 4.1 Loops

`while (c) body` becomes

```wasm
block $brk
  (br_if $brk (i32.eqz c))       ;; the entry test
  loop $top
    body
    (br_if $top c)               ;; the test at the bottom
  end
end
```

This is **loop rotation**. Each iteration executes one conditional branch, at the bottom, instead of a test at the top plus an unconditional branch back. The price is a second copy of the condition, at the entry. `for` puts the step before the bottom test, and `do … while` has no entry test. A `block $cont` around the body exists only when the body uses `continue`, and the outer `block $brk` only when something branches to it. The running example above shows the shape.

### 4.2 `switch`

A `switch` whose `case` labels all sit at the top level of its compound body becomes a nest of blocks, one per case label. The dispatch sits in the innermost block, and each case's code follows the `end` of its own block. Falling through from one case into the next is then reaching the end of a block, which costs nothing, and `break` leaves the outermost block. The controlling value goes into a local first. The dispatch is one `br_table` when the cases are dense, and a chain of `br_if (i32.eq …)` otherwise. The code's density test (`switch_` in `codegen.ts`) requires an `i32` value, at least four cases, a range of at most 4,096 values, and a range of at most three times the number of case values plus four.

```c
switch (c) {
case 0: r = 10;
case 1: r += 1; break;
case 2: r = 20; break;
case 3: r = 30;
default: r -= 1;
}
```

compiles to

```wasm
block                          ;; $brk
  block                        ;; default
    block                      ;; case 3
      block                    ;; case 2
        block                  ;; case 1
          block                ;; case 0
            local.get 2
            br_table 0 1 2 3 4 ;; c = 0, 1, 2, 3 → its case; anything else → default
          end
          i32.const 10  local.set 1               ;; case 0, falls into case 1
        end
        local.get 1  i32.const 1  i32.add  local.set 1
        br 3                                      ;; break
      end
      i32.const 20  local.set 1  br 2             ;; case 2; break
    end
    i32.const 30  local.set 1                     ;; case 3, falls into default
  end
  local.get 1  i32.const 1  i32.sub  local.set 1  ;; default
end
```

(instructions joined on lines for space).

### 4.3 `goto`: basic blocks in a dispatch loop

A function containing `goto`, or a `switch` whose case labels are nested inside other statements (Duff's device), cannot be expressed this way. ctk-c lowers it in two steps (`lower` and `cfgBody` in `codegen.ts`). First the statements become **basic blocks**, straight-line sequences of expression trees each ending in a terminator: a jump, a conditional jump, a multi-way test for a `switch`, or a return. Then the blocks are laid out in source order inside one `loop`, with a local `$state`:

```wasm
loop $L
  block $B[n-1] … block $B1 block $B0
        (br_table $B0 $B1 … $B[n-1] (local.get $state))   ;; dispatch
      end $B0   code of basic block 0
    end $B1     code of basic block 1
  …
  code of basic block n-1
end
```

Leaving `block $B[k]` lands at the start of basic block k. A jump from block i to the next block, i + 1, is free, because the code simply falls through. A jump forward to block j > i + 1 is a direct `br` out of the enclosing blocks, to the end of `$B[j]`. Only a backward jump (j ≤ i, which includes every loop's back edge) sets `$state = j` and branches to `$L`, where the `br_table` dispatches. The function enters with `$state = 0`, because locals start at zero.

This handles any control flow. That includes jumps into loop bodies and **irreducible** control flow, where a loop has more than one entry and which no nesting of blocks and loops expresses directly. The cost is one indirect branch per backward jump. Here is a `goto` into the body of a `while` loop:

```c
int f(int n) {
  int i = 0;
  if (n > 5) goto inside;
  while (i < n) {
    i += 2;
  inside:
    i++;
  }
  return i;
}
```

It becomes eight basic blocks:

| block | code | terminator |
|---|---|---|
| B0 | `i = 0` | `n > 5` ? B1 : B2 |
| B1 | (the `goto`) | jump B5 |
| B2 | (after the `if`) | jump B3 |
| B3 | | `i < n` ? B4 : B7 |
| B4 | `i += 2` | jump B5 |
| B5 | `inside: i++` | jump B6 |
| B6 | (the loop's end) | jump B3: **backward** |
| B7 | `return i` | |

`--trace` prints, with block names added in the comments:

```wasm
loop                                           ;; $L
  block block block block block block block block
                    local.get 2
                    br_table 0 1 2 3 4 5 6 7 0   ;; the dispatch on $state
                  end                            ;; B0
                  i32.const 0  local.set 1
                  local.get 0  i32.const 5  i32.gt_s
                  br_if 0                        ;; → B1
                  br 1                           ;; → B2
                end                              ;; B1
                br 3                             ;; → B5, forward: the goto into the loop
              end                                ;; B2: empty, falls into B3
            end                                  ;; B3
            local.get 1  local.get 0  i32.lt_s
            br_if 0                              ;; → B4
            br 3                                 ;; → B7
          end                                    ;; B4
          local.get 1  i32.const 2  i32.add  local.set 1
        end                                      ;; B5
        local.get 1  i32.const 1  i32.add  local.set 1
      end                                        ;; B6
      i32.const 3  local.set 2
      br 1                                       ;; backward to B3: $state = 3, back through the dispatch
    end                                          ;; B7
    local.get 1
    return
end
i32.const 0  return                              ;; falling off the end (unreachable here)
```

Only the loop's back edge, from B6 to B3, passes through the `br_table`. The `goto` itself is a forward `br`. The design document records the alternatives that were rejected. One is a CFG plus a general structurizer, such as the Relooper or a stackifier, for every function: "more machinery than C needs; C's statements are already structured". The other is generating instruction lists directly, without the tree IR, which would lose exact folding, rule-based peepholes and provenance.

A function compiled this way is one WebAssembly loop whatever its C loops are, so apps/wasm's backend sees one loop with a `br_table` at its header. Whether that costs much natively was not measured in C1 or C2.

### 4.4 `--goto-all`: checking the scheme with every test

A scheme used only by functions with `goto` would be tested only by the few programs that contain one. `--goto-all` compiles every function with the basic-block scheme, and the test suite runs every program twice, structured and with `--goto-all`. So all of the tests check the scheme, not only the programs with `goto`. The flag found a bug in C1's first vertical slice. On `control.c` with `--goto-all`, ctk-c computed `collatz(27) = 70` where clang computed 111: in the basic-block lowering of `if`/`else`, starting the `else` block made the `then` block fall through into it. An explicit jump to the join block fixed it.

Two features remain outside the scheme. A `goto` or a label inside a GNU statement expression is refused with an error (c-testsuite's 00213), and so is computed `goto` (`goto *p`, a GCC extension).

## 5. The C library

Phase C2 gave ctk-c a C library, written in C for this compiler and compiled by ctk-c with every hosted program. Nothing in it is copied from another libc. At 088134c, `apps/c/libc/src` holds 3,711 lines (the sources say "about 3,600") and `libc/include` 500 lines of headers. The freestanding headers (`stddef.h`, `stdint.h`, `stdarg.h`, `limits.h`, `float.h` and others) stay in `apps/c/include`.

| Header | Contents |
|---|---|
| `string.h`, `strings.h` | the `mem*` and `str*` functions, `strerror`, `strtok`, `strdup`, `strndup` |
| `stdlib.h` | `malloc`, `free`, `calloc`, `realloc`, `aligned_alloc`; `strtol` and family; `strtod`, `strtof` (correctly rounded, decimal and hex); `atoi`…; `qsort` (a stable merge sort, heapsort when there is no memory for the scratch); `bsearch`; `rand` (glibc's TYPE_3 generator, so programs print glibc's numbers); `abs`, `div`…; `atexit`, `exit`, `_Exit`, `abort`; `getenv` |
| `stdio.h` | `printf` and every variant, the `scanf` family, buffered streams on WASI descriptors, `fopen`, `freopen`, `fseek`, `ftell`, `remove`, `rename`, `tmpfile` on an in-memory file system, `perror` |
| `math.h` | all of C11's `double` functions and their `float` forms |
| `ctype.h`, `errno.h`, `assert.h`, `time.h`, `inttypes.h`, `wchar.h` (types and a few functions), `alloca.h` | |
| `setjmp.h` | an `#error` |

### 5.1 How the library is compiled

The library is ordinary C11, compiled like the program. `compileProgram` preprocesses, parses and analyzes each library unit, links them with the program's units (section 6), and generates code only for what `_start` reaches. Analyzed library units are cached per process by path, text and defines. A corpus run of 1,700 programs therefore analyzes the library once, and dead library code costs nothing in the module. A hosted compile of a hello-world program took about 0.4 seconds and gave a 9.9 KB module (C2's diary, Step 2).

### 5.2 malloc: boundary tags, segregated lists, `memory.grow`

The heap runs from `__heap_base`, after the data and the stack, to the end of linear memory. It is a sequence of **chunks**. A chunk of size S (a multiple of 16, at least 16) is laid out as:

```text
c+0   prev_size   the size of the chunk before c (valid only when that chunk is free)
c+4   head        S | CINUSE (c is allocated) | PINUSE (the chunk before c is allocated)
c+8   payload     16-aligned; a free chunk keeps its list links (next, prev) here
```

This is the **boundary-tag** method. From any chunk, `c + S` is the next chunk. When the chunk before c is free, its size is stored in c's `prev_size`, which is written when that chunk is freed, so `c - prev_size` reaches it. `free` therefore merges a chunk with both neighbours in constant time, and no two free chunks are ever adjacent. An allocation of n bytes takes a chunk of n + 8 bytes rounded up to 16, so the 8 bytes of `prev_size` and `head` are the per-allocation overhead.

Free chunks are kept in **segregated free lists**: one doubly linked list per size class, so a request looks only at chunks of about the right size. `malloc.c` has an array of 160 list heads, with one class per 16 bytes below 1 KiB and then four classes per power of two (`bin_of`). A request takes the first fitting chunk of the first non-empty list at or above its class and splits off what it does not need. The last chunk is the **top**, the untouched rest of memory, which is never in a list. When no free chunk fits, the request is cut from the top, and when the top is too small it grows by whole 64 KiB pages with `memory.grow` (`__builtin_wasm_memory_grow`, clang's name, so that clang can compile the library too). `realloc` grows in place when the next chunk is free or is the top. A debugging walk, `__ctk_heap_check()`, checks the heap and the lists for the tests.

The coordinator's stress program checks it under load: 200,000 random `malloc`, `calloc`, `realloc` and `free` operations of up to 70 KB each, checking every byte, gave `malloc corrupt=0` on all three engines. One test outcome depends on the engine. `malloc(SIZE_MAX / 2)` asks for 2 GiB, which a wasm32 memory can hold on the native runtime but not in the interpreter, which stops at 16,384 pages. The test now asks for `SIZE_MAX - 64`, which fails everywhere, glibc included.

### 5.3 printf: exact decimal output of a double

A double is a number m · 2^e with an integer significand m (53 bits) and an exponent e. Its decimal expansion is finite. For e ≥ 0 it is the integer m · 2^e. For e < 0 it is m · 2^e = (m · 5^−e) / 10^−e, the integer m · 5^−e followed by −e decimal places. The smallest subnormal, 2^−1074, has 767 significant digits. A printf that prints what glibc prints must produce these digits exactly and round them to the requested precision. The C standard and glibc round to nearest, with ties to even.

The obvious algorithm produces digits by repeated multiplication: multiply by 10, take the integer part as the next digit, subtract it, repeat. In floating point it is wrong, because each multiplication by 10 rounds. The product of a 53-bit significand and 10 needs up to 57 bits, so the low bits of the remainder, which hold the later digits, are discarded at every step. CTK-006's `scripts/18-naive-float-digits.py` makes this concrete:

```text
x = 0.1
  exact, 30 digits: 0.100000000000000005551115123125
  naive, 30 digits: 0.100000000000000000000000000000
x = 0.3
  exact, 30 digits: 0.299999999999999988897769753748
  naive, 30 digits: 0.300000000000000000000000000000
100000 random doubles in [0, 1): naive 17 significant digits wrong for 64268 (64.3%)
```

For 0.1, the first multiplication gives 1.0000000000000000555…, which rounds to exactly 1.0, and the rest of the expansion is gone. For 0.3, the first product rounds up to 3.0, so even the first digit is wrong: the double nearest 0.3 is below 0.3, and `%.17g` must print `0.29999999999999999`. Seventeen significant digits are enough to identify any double, and the naive loop gets them wrong for almost two thirds of random doubles.

`printf.c` instead computes with integers only. `exact_digits` holds the significand as a multi-word integer in base 10⁹, with up to 96 words of nine decimal digits each. It multiplies by 2^29 at a time for a positive exponent, or by 5^13 at a time for a negative one, using `mul_small`, which multiplies each word by a 32-bit factor with a 64-bit intermediate and carries. The words are then written out as decimal digits. `round_digits` keeps the first n digits and rounds the rest to nearest with ties to even: up if the next digit is above 5, or is 5 followed by any non-zero digit, or is exactly 5 after an odd digit. No floating-point arithmetic is involved, so `%f`, `%e` and `%g` are exact at any precision, and `%a` is exact from the bits. The output is streamed through a callback, so `%.1000f` needs no large buffer. Every member of the family (`printf`, `fprintf`, `snprintf`, `dprintf` and so on) writes through one formatter, `__ctk_format`.

The interpreter runs its `i64` arithmetic as JavaScript BigInts, which makes this code slow there. C2 measured the interpreter at about 2 million WebAssembly instructions a second: a 20-million-iteration loop took 54 seconds. C2 kept the algorithm, which is fast natively, and sized the interpreter tests down instead.

The result was tested against glibc on a table of 900 lines of flags, widths, precisions, lengths and doubles in every conversion. 899 lines matched on the first comparison, including `%a`, `%.400f` of the smallest subnormal, `%.60e` of 0.1, `%f` of `DBL_MAX` and ties-to-even at every precision. The remaining line is `%#.3g` of 999.5. glibc 2.39 prints `1.e+03`, and ctk-c prints `1.00e+03`. C11 7.21.6.1 says that with `#` trailing zeros are kept and the e-style precision is P − 1 = 2, which gives `1.00e+03`. C2's agent concluded that glibc departs from C11 here, when rounding carries into a new digit and switches to e-style, and the test skips that one combination with a comment.

### 5.4 strtod: correct rounding

The inverse problem is converting decimal text to the nearest double. A conversion is **correctly rounded** when its result is the double nearest the exact decimal value, with ties to even. The difficulty is that the decimal value may lie extremely close to the midpoint between two doubles, and only exact arithmetic can tell which side it is on. The classic hard input, 2.2250738585072011e-308, lies at the boundary of the subnormal range.

`strtod.c` collects the significant digits D, keeping at most 800, and an exponent E. A dropped non-zero digit leaves a sticky 1 after them, which cannot change a rounding decision, since a halfway point between two doubles has at most 768 significant digits. The value is then X = D · 10^E = L / R with integers L = D · 10^max(E,0) and R = 10^max(−E,0), held in base 2³² with up to 210 words. The algorithm (`nearest_`):

1. **A first candidate** from the top 64 bits of L and R. `(double)top64(L) / (double)top64(R)` gives a quotient in (0.5, 2), scaled by 2^(bits(L) − bits(R)). It is within a few units in the last place of the answer.
2. **Exact comparisons with the halfway points.** For a candidate m · 2^e, the halfway point above it is (2m + 1) · 2^(e−1). `cmp_x` decides the sign of X − h · 2^he by comparing L · 2^a with h · R · 2^b in multi-word integers, with no division. If X is above the upper halfway point, the candidate moves up one unit. If it is below the lower halfway point, the candidate moves down. That lower point is half the gap to the next double down, which is a quarter unit when m is a power of two, because the spacing halves below it.
3. **Ties go to even**: when X equals a halfway point exactly, the candidate with an even significand wins.

Hexadecimal input is exact binary and is rounded directly. `strtof` uses the same code with a `float` format, so it never rounds twice. Comparing with glibc turned up one difference in `errno`. glibc sets `ERANGE` when the result is subnormal (or zero) and inexact, but not for an exact subnormal such as `0x1p-1074`. ctk-c had set it only for zero, and `nearest` now reports inexactness for such results. The coordinator's stress program then ran 20,000 round trips of random bit patterns through `%.17g` and back with no failure, together with the hard cases.

### 5.5 math: accuracy, measured

The functions WebAssembly has an instruction for (`sqrt`, `fabs`, `floor`, `ceil`, `trunc`, `rint`, `nearbyint`, `fmin`, `fmax`, `copysign`) are single instructions, which are exact or correctly rounded. `fmod`, `remainder`, `frexp`, `ldexp`, `modf`, `scalbn` and `nextafter` are computed exactly. The rest use double precision, with **double-double** arithmetic where the last bits matter: a value is held as an unevaluated sum hi + lo of two doubles, and products are formed exactly with Dekker's algorithm. That covers the cores of `exp` and `log`, and `pow`. The polynomials are truncated Taylor series whose coefficients are written as `1.0 / n!` and folded by the compiler, so no coefficient table was copied from anywhere. The split constants (ln 2 in two parts, π/2 in four) were computed with exact arithmetic: ln 2 by its series and π by Machin's formula.

Trigonometric functions must first reduce the argument modulo π/2. Below 2^20 quadrants, the Cody–Waite method subtracts n · π/2 with π/2 split into four parts, so each partial product is exact. Above that, the products are no longer exact. The libc tests found it: `sin`, `cos` and `tan` of 10^10 and `sin(10^15)` differed from glibc in the fifth digit. C2 added **Payne–Hanek** reduction for large arguments. It multiplies the 53-bit significand by a 192-bit window of 1,280 bits of 2/π, and reads the quadrant and the fraction from the product. The bits of 2/π were computed with integer arithmetic, π by Machin's formula to 1,700 bits, and agree with a Gauss–Legendre computation to 510 decimal places. `sin` and `cos` now match glibc to 17 significant digits from 10^6 to 1.8 · 10^308. C2's diary records one argument, 5.319372648326541e+255, the classic hardest case for reduction, where glibc 2.39's `cos` gives −4.68716592425462e-19. ctk-c gives −4.687165924254627611e-19, which is what an exact computation in Python with π to 1,700 bits gives.

Accuracy is measured in **ulps** (units in the last place). The error of a result is its distance from the exact value, divided by the spacing of doubles at that point. 0.5 ulp is the best a rounded result can do, and a function is correctly rounded on an argument when its result is the exact value rounded to double. `scripts/15-math-accuracy.ts` compiles one C file twice. Built by ctk-c with its library, it computes each function on 4,000 arguments spread over its domain and prints the bits of every argument and result. Built by gcc against glibc, it reads those lines, computes glibc's results on the same arguments, and compares both with the function computed in x87 `long double` (64-bit significands). The arguments are read, not recomputed: the first measurement recomputed them with a generator that calls `exp2`, so where the two libraries' `exp2` differ in the last bit, the two sides evaluated `sin` at different arguments. That run reported 10^16 ulps for `sin` and 25 for `pow`. The lesson in C2's diary is that "a reference harness must not recompute its inputs with the functions under test".

The measurement, from `apps/c/README.md`:

| function | ctk-c max ulp | ctk-c mean ulp | correctly rounded | glibc max ulp | glibc mean ulp |
|---|---:|---:|---:|---:|---:|
| exp | 0.534 | 0.2470 | 99.8 % | 0.501 | 0.2469 |
| exp2 | 0.510 | 0.2509 | 99.7 % | 0.503 | 0.2509 |
| expm1 | 0.565 | 0.2476 | 99.5 % | 0.743 | 0.2589 |
| log | 0.500 | 0.2515 | 100.0 % | 0.503 | 0.2515 |
| log2 | 0.500 | 0.1273 | 100.0 % | 0.519 | 0.1274 |
| log10 | 0.500 | 0.2495 | 100.0 % | 1.501 | 0.3079 |
| log1p | 1.497 | 0.3312 | 85.6 % | 0.734 | 0.2575 |
| pow | 0.518 | 0.2524 | 99.8 % | 0.502 | 0.2524 |
| cbrt | 0.500 | 0.2505 | 100.0 % | 2.449 | 0.6392 |
| hypot | 0.825 | 0.2480 | 89.0 % | 0.512 | 0.2282 |
| sin | 0.679 | 0.2486 | 98.7 % | 0.504 | 0.2479 |
| cos | 0.624 | 0.2516 | 98.1 % | 0.508 | 0.2506 |
| tan | 1.933 | 0.4021 | 68.1 % | 0.515 | 0.2535 |
| asin | 2.772 | 0.4849 | 62.1 % | 0.501 | 0.2527 |
| acos | 2.052 | 0.3287 | 81.2 % | 0.505 | 0.2489 |
| atan | 1.090 | 0.1825 | 99.2 % | 0.500 | 0.1799 |
| atan2 | 1.104 | 0.3216 | 83.0 % | 0.503 | 0.2518 |
| sinh | 1.317 | 0.2753 | 92.7 % | 1.507 | 0.3050 |
| cosh | 0.976 | 0.2757 | 92.0 % | 0.976 | 0.2784 |
| tanh | 1.359 | 0.2728 | 96.5 % | 1.728 | 0.2660 |
| asinh | 1.431 | 0.3127 | 81.9 % | 0.983 | 0.3070 |
| acosh | 2.124 | 0.3797 | 73.6 % | 1.343 | 0.3283 |
| atanh | 2.163 | 0.4011 | 72.3 % | 1.375 | 0.3050 |

Ten functions are under 0.7 ulp and correctly rounded on 98 % or more of the arguments: exp, exp2, expm1, log, log2, log10, pow, cbrt, sin and cos. ctk-c's worst case is lower than glibc's for seven functions (expm1, log, log2, log10, cbrt, sinh and tanh) and equal for cosh. glibc's is lower for the other fifteen. The largest gaps are asin (2.77 against 0.50 ulp), acos (2.05 against 0.51) and tan (1.93 against 0.52). The measurement found two problems, both fixed. expm1 was at 3.7 ulp: its series below 0.35 stopped one term short, and x^13/13! is 3.4 ulps there. Above 0.35 it computed exp(x) − 1, and it now forms e^x as a double-double and subtracts 1 before the final rounding. That brought it to 0.57 ulp. sinh below 1 used expm1 and two divisions, and it now sums its Taylor series, going from 3.2 to 1.3 ulp. The measurement also showed that the old header of `math.c` had claimed "within 2 ulps" for functions that were not. The header now lists the measured figures. C2's diary names asin and acos (2.8 and 2.1 ulp) as the weakest, losing accuracy in `π/2 − 2 asin(s)`, and suggests a double-double `atan` as the fix.

### 5.6 stdio on WASI file descriptors, and files in memory

The three standard streams are WASI file descriptors 0, 1 and 2. A stream (`struct __ctk_file` in `__libc.h`) is a descriptor, a buffer, a buffering mode, flags and a pushed-back character. stdout is line-buffered and stderr unbuffered. stdin is buffered, and reading it flushes stdout first. Writing ends in `fd_write` with one I/O vector, retried until everything is written, and reading in `fd_read`. A read of 0 bytes is end of file, as for `read(2)`.

WASI gives a program access to directories only if the host preopens them, and ctk-c's three hosts preopen none. `fopen`, `freopen`, `remove`, `rename`, `tmpfile` and `tmpnam` therefore work on an **in-memory file system** in the library. Files are linked records of a name and a growable byte array, and they live as long as the program. A program can write a file, read it back, seek in it, rename it and remove it, and nothing reaches the host's disk. c-testsuite's 00187, which writes a file and reads it back, motivated it.

### 5.7 setjmp is refused

`setjmp.h` consists of an `#error`: "setjmp and longjmp are not supported by ctk-c on wasm32 (no way to unwind the wasm stack)". `longjmp` must abandon every frame between itself and the `setjmp`. On a native machine that means resetting the stack pointer and jumping. In WebAssembly the frames that matter live on the engine's internal call stack, which the program can neither read nor reset. The only way to leave several WebAssembly frames at once is an exception, through the exception-handling proposal, which neither ctk-c nor apps/wasm implements. A program that includes `setjmp.h` fails at compile time rather than misbehaving at run time.

### 5.8 The library under clang

The library is plain C11, so clang 18 compiles it for wasm32 too (`scripts/14-libc-clang.ts`, linked with rust-lld). The same 14 test programs, compiled by clang against ctk-c's library, run on the interpreter and are compared with ctk-c's build and with gcc + glibc. The first run failed all 14, and the failures exposed two things only another compiler could:

- **clang renames `main`** (section 2.7), so `crt1.c` has a clang branch: a weak `__main_void` that fetches the arguments and calls a weak `__main_argc_argv`.
- **clang lowers `__builtin_fmin` to a call of `fmin`.** The library's `fmin` was written as `__builtin_fmin` after the NaN cases, so under clang it called itself until `wasm trap: call stack exhausted`. Under compilers other than ctk-c, `fmin` and `fmax` are now plain C (`#ifndef __ctk_c__`).

After the fixes, 13 of 14 programs agree, and with `-fno-builtin` all 14 do. The remaining difference is `fmax(-0.0, 0.0)`. clang folds it at compile time to −0, which C11 F.10.9.2 allows, while glibc and ctk-c's library return +0.

## 6. Linking several files

Before C2, ctk-c compiled one file, and an `extern` variable needed a definition in the same file. C2 added a linker, `link.ts`. A compiler that produces object files would link after code generation, resolving relocations in the code. ctk-c links earlier, after semantic analysis and before code generation. Each translation unit is preprocessed, parsed and analyzed on its own, so `static` names, struct tags and typedefs stay per file. Then `link()` unifies the symbols with external linkage by name, and codegen generates the whole program at once, looking every symbol up through a function `canon` that maps a unit's symbol to the program's canonical one.

The reasons are in C2's diary. Data layout needs only sema's output (sizes and initializers), and codegen's reachability walk then drops every library function a program does not call, with no relocations and no separate dead-code pass. Keeping analyzed units immutable lets the library's units be cached and linked into many programs. The canonical symbols are fresh copies, and codegen's symbol maps canonicalize on every access instead of rewriting the trees.

The rules are a static linker's:

- **One canonical symbol per external name.** It is a copy of the definition, or of the first declaration when nothing defines the name, with the attributes of all declarations merged (`export_name`, `import_module`, `import_name`, `visibility`).
- **Two definitions are an error**: two function bodies, or two initialized definitions of a variable (`duplicate definition of 'f' (first defined at …)`).
- **Tentative definitions merge.** `int x;` without an initializer, in several files, is one object, as with `-fcommon`, and the largest wins. An initialized definition takes precedence over tentative ones.
- **A function and a variable of one name are an error** (`'x' redeclared as a different kind of symbol`), and so are **two prototypes with different WebAssembly signatures** (`conflicting types for 'f'`). `main` is excepted, because `_start` calls it with `(argc, argv)` whatever it takes: a call passes zeros for missing parameters and drops extra arguments and unwanted results.
- **A program's definition replaces the library's**, as an archive member that is never pulled in, and the library's declarations of that name then no longer count. GCC torture test 20090711-1 defines `long long div(long long)`, which the linker first rejected as conflicting with the library's `div_t div(int, int)`.

C2's diary notes where this differs from a real archive. A static linker pulls in a whole object file when it needs one symbol from it, and if that object also defines a symbol the program defines, the link fails. Here the program always wins. `test/link.test.ts` covers the rules: externs across three units, a `static` of the same name in two units, tentative definitions with and without an initializer, a user `rand` overriding the library's, `main(void)` and `main(int, char **)`, a freestanding two-unit program, and six linker errors with their positions.

## 7. WASI and the three engines

### 7.1 A WASI command, from `_start` to `proc_exit`

**WASI** (the WebAssembly System Interface) defines host functions that give a module access to arguments, environment, files, clocks and process exit. ctk-c targets **preview1**, whose functions are imported from the module name `wasi_snapshot_preview1`. Their pointer arguments are `i32` offsets into the module's exported memory. A **command** is a module that exports `_start`. The host instantiates the module and calls `_start` once.

`libc/src/__libc.h` declares each WASI function the library uses with one macro:

```c
#define __WASI(name) __attribute__((import_module("wasi_snapshot_preview1"), import_name(#name)))

__WASI(fd_write) int __wasi_fd_write(int fd, const __wasi_iovec *iovs, size_t n, size_t *done);
__WASI(proc_exit) _Noreturn void __wasi_proc_exit(int code);
__WASI(args_sizes_get) int __wasi_args_sizes_get(size_t *argc, size_t *bufsize);
…
```

`crt1.c` is linked only into programs that define `main`, and its `_start` is three lines:

```c
__attribute__((export_name("_start"))) void _start(void) {
  char **argv;
  int argc = args(&argv);     /* args_sizes_get, two mallocs, args_get; a null-terminated argv */
  exit(main(argc, argv));
}
```

```mermaid
sequenceDiagram
  participant H as host (engine)
  participant S as _start (crt1.c)
  participant M as main
  participant E as exit (stdlib.c)
  H->>S: call _start
  S->>H: args_sizes_get, args_get
  S->>M: main(argc, argv)
  M->>H: fd_write (through printf, puts, …)
  M-->>S: return code
  S->>E: exit(code)
  E->>E: atexit handlers, in reverse order
  E->>H: fd_write (flush every stream)
  E->>H: proc_exit(code)
  Note over H: ends the instance; code is the exit status
```

`proc_exit` does not return, and each host implements it in its own way. The interpreter's host throws a `WasiExit` that `runWasi` turns into the exit code, the native host calls `_exit`, and wazero returns a `sys.ExitError`. If `_start` returns without calling `proc_exit`, the exit code is 0, as in wasmtime and wazero. `abort()` is `__wasi_proc_exit(134)`, which is 128 + SIGABRT, what a shell reports for glibc's `abort`, without flushing the streams. A trap prints `wasm trap: MESSAGE` on stderr and also exits with 134 on every engine. The two outcomes are distinguishable by the message, which is what lets the torture runner tell a test's `abort` (a wrong value) from a trap.

### 7.2 The three engines

An **engine** is a program that runs a WebAssembly module. `--run --engine E` selects one:

| Engine | What runs the module | WASI host |
|---|---|---|
| `interp` | apps/wasm's reference interpreter | `src/wasi.ts`, in TypeScript, without Node APIs |
| `native` | apps/wasm's x86-64 backend, the module compiled into a shared object linked with apps/wasm's runtime | `native/wasi-host.c`, built with `cc` |
| `wazero` | wazero v1.9.0's optimizing compiler | wazero's own `wasi_snapshot_preview1`, behind `tools/wazero-run` (Go) |

- **The interpreter** is phase 1's. apps/wasm translates the module into its SSA IR, in which every op has an `eval` with WebAssembly's exact semantics, and the interpreter executes that IR. It passes the specification suite, and it is the reference against which everything else is checked, at about 2 million instructions a second.
- **The native engine** is phase 2's compiler, with phase 3's optimizations, which were merged into `ctk-008/c` before C2 began. apps/wasm's backend compiles the module to x86-64 assembly, which is assembled into a shared object and linked with apps/wasm's runtime (`libctkwasm`). The runtime reserves the memory region (8 GiB, grown with `mprotect`) so that out-of-bounds accesses fault in a guard region. `wasi-host.c` `dlopen`s the module, supplies one C function per WASI import, instantiates the module and calls `_start`. The runtime calls an imported function with the plain SysV convention, so a WASI function in C is an ordinary C function with `uint32_t` parameters. It reads linear memory through the memory's fixed base and checks every pointer the module passes against the memory's size.
- **wazero** is an outside engine written in Go, whose compiler phase 0 measured and phase 2 compared against. `tools/wazero-run` is 65 lines: it instantiates wazero's own WASI, compiles the module, runs `_start` with the given arguments and the process's standard streams and clocks, and maps `sys.ExitError` to the exit code and any other error to `wasm trap: …` and 134. It builds offline from the Go module cache, from the same module apps/wasm's benchmarks use.

The three hosts are independent: two WASI implementations written by C2's agent (TypeScript and C) and one written by wazero's authors. When all three agree, both the compiler and the library's use of WASI are checked. The libc test programs give glibc's stdout, stderr and exit code on each of them. The corpus runners compare stdout and exit codes only, because trap messages differ in wording between engines (wazero adds a stack trace).

## 8. Testing

### 8.1 Two oracles

A test needs an **oracle**: something that says what the right output is. ctk-c uses two, each where it is strongest. **clang** is the oracle for the compiler. The same C program compiled by clang for wasm32 and run on the same interpreter must behave the same, because the ABI follows clang's. **gcc with glibc** is the oracle for the library. The same hosted program compiled natively against glibc must print the same text. In both cases the expected outputs are generated once and committed, so the tests in CI need neither clang nor gcc.

### 8.2 The clang differential

`scripts/01-diff-clang.ts` compiles a C file with ctk-c and with clang (`--target=wasm32 -O1 -nostdlib -nostdinc` with ctk-c's freestanding headers, `-fno-builtin`, linked by rust-lld with `--allow-undefined`). It runs both modules on apps/wasm's interpreter with the same small host (`putchar`, `print_int`, `print_double` and so on, in `src/host.ts`) and compares exit codes and output. Comparing in this way is called **differential testing**. It needs no specification of the right answer, only a second implementation that is assumed correct, and it finds every disagreement on the inputs tried.

C1's twelve test programs cover arithmetic and conversions, control flow with `goto` and Duff's device, pointers, structs, unions and bit-fields, function pointers and varargs, initializers, the preprocessor, floats, the struct and varargs ABI, a small printf written in C, GNU extensions and some algorithms. All twelve behave like clang in three modes: structured, `--goto-all` and `-O0`. `scripts/02-expected-from-clang.ts` writes clang's outputs as the programs' `.expected` files. Two disagreements during development were undefined behaviour, not bugs: `(unsigned char)300.7` (ctk-c 44, clang 3) and `us * us` overflowing `int`. The test now converts 200.7, and the other line wraps under both compilers.

A probe of 50 erroneous snippets checked the diagnostics. Every one was rejected with a position except `const int c = 1; c = 2;`, which C1 then made an error, plus three that clang also only warns about.

### 8.3 The library against gcc + glibc

`apps/c/test/libc/` holds 14 hosted programs: printf, scanf, strtod, string, stdlib, malloc, stdio, files, math, exit status, builtins, regressions, a program whose `main` returns without flushing, and a bare `int main(void) { return 7; }`. `scripts/10-libc-expected.ts` compiles each with `gcc -std=c11 -O1` against glibc and records its stdout, stderr and exit code, given argv[0] = `prog`, the test's arguments and its stdin. Each program then runs on all three engines, and all agree with glibc byte for byte, except the one `%#.3g` case of section 5.3.

Making a program print the same under ILP32 and LP64 took some care. `long` is 32 bits on wasm32 and 64 bits on x86-64, so `strtol`'s overflow points differ, and no 32-bit glibc was available (`gcc -m32`: `cannot find Scrt1.o`). The stdlib test therefore takes its boundary inputs from `LONG_MAX` and prints limit values by name (`LMAX`, `UMAX`, `-LMIN`). The overflow behaviour remains tested, at the data model's own limits.

### 8.4 c-testsuite

c-testsuite is a corpus of 220 single-file C programs, each with its expected output. It is read in place, compiled by ctk-c and never copied into the repository. Only the modules ctk-c produces are executed. A program passes when it exits with 0 and prints its `N.c.expected`. In C1, without a library, it served as a parse and type-check corpus: with a shim of prototypes for the hosted headers, 220 parsed, 219 type-checked and 217 compiled. C2 ran it for real (`scripts/12-c-testsuite.ts`, four jobs):

| engine | pass | the others |
|---|---:|---|
| interpreter | 216 | 00040, and the three below |
| native (x86-64) | 217 | 00207, 00213, 00219 |
| wazero | 217 | 00207, 00213, 00219 |

- **00040** is an eight-queens search by brute force. It passes natively and under wazero, and needs more than the interpreter's 120-second limit.
- **00207** declares a variable-length array. ctk-c refuses VLAs and defines `__STDC_NO_VLA__`, since VLAs are optional in C11.
- **00213** puts a label inside a statement expression, which is refused with a message.
- **00219** is the one wrong output. It asks `_Generic(ptr, int *: 1, int * const: 2, default: 20)` with `const int * const ptr`. The controlling type is `const int *`, which matches neither association, so the answer is 20. ctk-c's types carry no qualifiers, so `int *` matches and it prints 1. C2 did not fix it, because qualifiers on pointee types would touch every type comparison in sema. The coordinator notes that this failure is silent and suggests that a refusal would be safer until qualifiers are in the types.

The first run on the interpreter passed 211. Of its nine failures, four were wrong code or missing features in ctk-c, one was a missing library feature and one was a bug in the harness, which read sources as Latin-1 and so encoded UTF-8 string literals twice. All six were fixed (section 9). The final counts above were unchanged by all the language work that followed in Steps 7 to 9.

### 8.5 GCC's torture tests

`gcc.c-torture/execute` has 1,701 programs, from a sparse clone of the GCC repository outside this one. A test passes when it exits with 0, and it reports a wrong value by calling `abort`. `scripts/13-gcc-torture.ts` reads each test's DejaGnu directives (`dg-require-effective-target`, `dg-skip-if`, `dg-do run { target … }`, `-D` options) and evaluates them for `wasm32-unknown-wasi`, hosted and ILP32. It compiles with a 1 MiB stack and classifies each outcome. 57 tests do not apply to this target: they require trampolines, label values, indirect jumps, `__builtin_return_address`, untyped assembly, `__int128`, `mmap` or decimal floats. The final run, on the interpreter and natively:

| of the 1,644 that apply | count |
|---|---:|
| pass on the interpreter | 1,455 |
| pass natively (x86-64) | 1,455 (the same tests) |
| wrong result (`abort`) or trap | 6 |
| refused: an unsupported feature | 172 |
| other compile errors | 10 |
| needs GCC's optimizer | 1 |

The 1,461 that compile are the 1,455 passes and the six failures. The six failures are not wrong code in ctk-c:

- **bitfld-3, pr32244-1 and pr34971** compute with `unsigned long long : 40` bit-fields in 40 bits, as GCC does. C leaves bit-field types other than `int`, `unsigned` and `_Bool` to the implementation, and ctk-c computes in the declared type, 64 bits.
- **20021127-1** defines its own `llabs`, which aborts, and relies on GCC computing `llabs` as a builtin anyway.
- **builtin-types-compatible-p** needs qualifiers in types (`char *` against `const char *`).
- **pr67037** calls a function through a pointer of another type, which `call_indirect` refuses: `wasm trap: indirect call type mismatch`.

The other compile errors are six tests that include a header or file outside the directory (`signal.h`, `../../gcc.dg/…`), two with VLA parameters, a cast to a union type (960416-1) and `__alignof__` of a function (align-3). The test that needs GCC's optimizer is medce-1, which calls an undefined `link_error` that only dead code elimination removes.

The counts moved during C2 in a way that shows the method. The first interpreter run passed 1,439 of 1,469 programs that compiled. C2's agent then went through every failure, fixed the wrong code, and made ctk-c refuse the GCC attributes it had been ignoring although they change a program's meaning: `vector_size`, `scalar_storage_order`, `cleanup`, `constructor`, `destructor`, `transparent_union` and `alias`. Eleven of the aborts were `vector_size` tests that ctk-c had compiled as scalars. The next run therefore compiled fewer tests (1,440) and passed fewer (1,434). In the diary's words, "an ignored attribute that changes meaning is wrong code that looks like a pass; an error puts it in the 'unsupported' column where it belongs." Adding K&R definitions, C89's implicit `int`, GCC's builtins (`__builtin_*_overflow`, `alloca`, `classify_type`, `choose_expr`, `types_compatible_p` and others), `mode` and C23's `[[…]]` attributes then raised the final figure to 1,461 compiled and 1,455 passing.

### 8.6 What is refused, counted

Each refusal is an error at its line and column. The torture tests count how often each feature occurs in a corpus written to stress compilers:

| feature | torture tests refused |
|---|---:|
| inline assembly | 69 |
| GCC vector types (`vector_size`) | 43 |
| `_Complex` | 21 |
| variable-length arrays | 17 (and 2 VLA parameters, and c-testsuite's 00207) |
| nested functions | 12 |
| `scalar_storage_order` | 5 |
| `alias` | 3 |
| `__label__` (local labels) | 1 |
| `__builtin_va_arg_pack` | 1 |
| **total** | **172** |

Also refused, though no applicable torture test was counted against them: the `_Atomic(T)` type specifier, `_Thread_local`, computed `goto` (the torture tests that use label values are among the 57 that do not apply), `goto` or labels inside a statement expression (c-testsuite's 00213), and the attributes `cleanup`, `constructor`, `destructor` and `transparent_union`. `mode` is refused only for what C2 did not implement: it maps `QI`, `HI`, `SI`, `DI`, `byte`, `word` and `pointer` on integer and enum types to the integer type of that width (`withMode` in `sema.ts`). `setjmp.h` fails to compile on purpose (5.7).

### 8.7 The coordinator's independent checks

The phase agents wrote their own tests, which test the cases those agents thought of. The coordinator checked each phase with a program of its own before the next phase began.

- **After C1**, an adversarial program, checked by hand, value by value, and run through the differential in all three modes: "1/1 programs behave the same" each time, exit 3, 424 bytes of output. It covered integer promotions, signed `char`, `-1 < 0u`, `(long long)-1 < 0u`, shifts and the division of negatives, bit-fields (signed overflow to −4, unsigned wrap, `int : 0`, sizeof 8, offsetof 4), struct return, copy and layout, union punning (−1.5f = 0xBFC00000), `switch` with fallthrough and a `default` in the middle, `goto` into a loop body, varargs mixing `int`, `double` and `long long`, a static function-pointer table, designated initializers, static pointers to elements, 2-D arrays, compound literals, `?:` typing (`1 ? -1 : 0u` = 4294967295), `_Generic`, NaN comparisons, −0.0 and the preprocessor. The 13 benchmarks' checksums were also reproduced on both the interpreter and native code.
- **After C2**, the coordinator ran the full test suite (`apps/c`: 109 tests in both modes, every other workspace green) and both corpora natively and under wazero, with the same counts and the same failures. It checked the shared register-allocator fix on x86-64: the specification suite natively, in both builds (v1 18,830 and v2 27,343 passed, 0 failed), and the 13 benchmark checksums in both builds.
- **A libc stress program** (`various/libc-stress.c`), compiled with gcc -O1 against glibc and with ctk-c on its three engines. It formats 22 doubles in 12 formats, including subnormals, `DBL_MAX`, 999.5, 10^21, inf and nan. It does 20,000 strtod round trips and the hard strtod cases, exercises `strtol`, `sscanf`, `qsort` and `bsearch` on 1,000 integers, runs 200,000 random allocations, and checks string functions, `sqrt`, `exp`, `log`, `pow`, `sin(1e6)` and `atan2` to 17 digits, stderr, exit status 7 and `atexit`. The three engines were byte-identical. Against glibc, stdout differed in one field, `sizeof(long double)`, 8 against 16, and stderr and the exit code were equal.

## 9. Wrong code found and fixed

A **wrong-code bug** is the worst kind for a compiler: the program compiles without complaint and computes something else. The table lists every such bug the diaries record, with the input that found it. Each fix in C2 came with a regression test (`test/libc/regress.c`, `files.c`, `scanf.c`, `test/compile.test.ts`, and in apps/wasm `test/regalloc-edges.test.ts`).

| found by | what went wrong | fix |
|---|---|---|
| C1, the first program | `int main(void){return 42;}` exited with 2: every multi-digit literal was read as octal | octal only with a leading 0 |
| C1, the differential with `--goto-all` | `collatz(27)` = 70, not 111: in the basic-block lowering of `if`/`else`, the `then` block fell through into the `else` block | an explicit jump to the join block |
| C2, the library tests natively (`scanf.c`, `files.c`) | **apps/wasm's register allocator** failed on `vscan`: `no register left for a value that cannot be spilled` | below |
| c-testsuite 00204 | `va_arg` of a struct whose size is not a multiple of 4 advanced by the exact size; the caller pads every slot to 4 | the slot size is rounded up to 4 |
| c-testsuite 00204 | `va_arg(ap, struct S).x` loaded 4 bytes as a pointer: sema takes a member of an rvalue struct as `(*&base).m`, which changed the node's type, and codegen read the argument type from it | the `va_arg` node carries the named type in its own field (`of`) |
| c-testsuite 00218 | an enum without negative constants was `int`; GCC and clang make it `unsigned int`, so its bit-fields zero-extend | `unsigned int` |
| c-testsuite 00218 | a non-void function that falls off its end trapped (`unreachable`); C11 6.9.1p12 makes that undefined only if the caller uses the value | it returns 0 |
| torture pr33631 | `{ .m = 0 }` with `m` a union: an elided brace level read the designator again, and sema looped forever | the used-up designation is passed down as empty |
| torture bf-sign-2, bitfld-1 | a bit-field whose values fit an `int` did not promote to `int` | promoted at every read |
| torture pr92904 | a 32-aligned struct through `...`: the caller aligned the slot within the 16-aligned buffer, the callee aligned the absolute address | both cap the slot alignment at 16 |
| torture bcp-1 | `__builtin_constant_p(&global)` was 1; GCC gives 0 (an address known only at link time) | 0 |
| torture 920728-1 | `return;` in an implicit-`int` function produced an invalid module (`type mismatch`) | it returns 0 |
| torture printf-2, user-printf | `fclose` of a `stdout` reopened by `freopen` freed the static `FILE`, and later output trapped out of bounds | (library) a standard stream is closed, not freed |
| torture 20000227-1 | a raw 0xff byte in a string literal became U+FFFD (3 bytes), because sources were decoded as UTF-8 | invalid bytes are kept as themselves |
| torture pr58943 | `x[0] \|= f()` where `f` changes `x[0]`: C leaves the order unspecified, GCC and clang evaluate the right operand first, ctk-c did the left | the right operand first when it may have effects |
| the library tests (`bare.c`) | a module with `call_indirect` (through `exit`'s handlers) but no address-taken function had no table: `unknown table 0` | an empty table whenever there is an indirect call |

The library had its own wrong results, found by comparing with glibc or by measuring:

| found by | what went wrong | fix |
|---|---|---|
| strtod against glibc | `ERANGE` only for a zero result | also for inexact subnormal results, as glibc |
| math against glibc | `sin`, `cos`, `tan` of 10^10 and `sin(10^15)` wrong from the fifth digit (Cody–Waite exact only below 2^20 quadrants) | Payne–Hanek with 1,280 bits of 2/π |
| the accuracy measurement | `expm1` 3.7 ulp (a missing series term; exp(x) − 1 above 0.35) | 0.57 ulp |
| the accuracy measurement | `sinh` below 1: 3.2 ulp | its Taylor series: 1.3 ulp |
| clang compiling the library | `fmin`/`fmax` recursed infinitely under clang | plain C under other compilers |

### 9.1 The register-allocator bug in the shared backend

One bug was not in ctk-c. The C2 brief allowed changes to apps/wasm only for real bugs with a test, and this was one. After the library gained `scanf`, `files.c` and `scanf.c` compiled fine to WebAssembly but failed in apps/wasm's x86-64 backend:

```text
Error: vscan: no register left for a value that cannot be spilled (%1520)
    at Round.assignColors (…/apps/wasm/src/backend/common/regalloc.ts:623:36)
```

Phase 2's allocator (iterated register coalescing over SSA with **block parameters**, which take the place of phi nodes: a jump passes arguments, and the target block receives them as parameters) handles a value that does not fit in registers by **spilling** it. The value is stored to a stack slot, and each use is preceded by a **reload**, which loads it into a register right before the instruction. A reload must itself get a register: reloads are marked as not spillable, or spilling would never end.

In `vscan`, the loop's back edge passes 18 values to the loop header. The allocator spilled some of them, and each spilled value used by the jump was reloaded right before the jump. With all of them reloaded before one instruction, the reloads needed 18 or more registers at the same point, more than x86-64 has free. No amount of spilling could make this function colorable, which is why the error said "cannot be spilled".

C2's agent made a reproducer: 24 values updated in a loop, then a call, which clobbers the caller-saved registers and so forces the new values to be spilled, with the back edge passing all 24. Before the fix it failed with `f0: no register left for a value that cannot be spilled (%318)`. The fix in `spillNode` (commit 8f0b862) reuses an existing mechanism, `spillParam`, which already made a spilled block parameter live in its slot. Each edge into the block stores its argument directly into the parameter's slot, through a reload that lives only up to that store. The fix has two parts:

1. When a spilled value is passed by a single-target jump to a block parameter, that **parameter is spilled too**. The jump's arguments are then stored one at a time into slots, each reload living only until its store, instead of all being reloaded at once to live until the jump.
2. A spilled parameter whose only remaining uses pass it to itself (a loop that leaves the value unchanged) is **removed**, with its argument, from every edge into its block. Without this, the next round of allocation sees the parameter live again and its self-arguments need registers at the jump. This was the second failure (`%1825`), which appeared after the first half of the fix alone.

`paramSpillable` refuses a parameter to which a multi-target terminator passes different arguments, since `spillParam` cannot store per edge. C2's diary states the general lesson: in this allocator, uses of a reload are not spillable, so "any rewrite that concentrates reloads at one instruction can make a function uncolorable however many slots there are". After the fix, apps/wasm's 140 tests pass in both modes, and the coordinator's rerun of the native specification suite and the benchmark checksums in both builds confirmed it. The RV32 backend uses the same allocator, and its tests are in the same suite.

## 10. The benchmarks: checksums and instruction counts

The 13 benchmarks of apps/wasm (fib, sieve, matmul, nbody, mandelbrot, fannkuch, sha256, chacha20, crc32, quicksort, xorshift64, jacobi2d, binary_trees) are freestanding C. `bench.h` defines its own types, `memcpy` and `memset`. They compiled unchanged on the first try. Every checksum equals clang's, on the interpreter at a tenth of the interpreter's n (`scripts/03-bench-checksums.ts --div 10`) and natively through apps/wasm's x86-64 backend at the full n (`scripts/05-bench-native.ts`). `test/bench.test.ts` checks six of them in CI at a small n.

**Nothing was timed.** The comparison with clang is in static instruction counts, which say how much code there is and not how fast it runs. The clang modules are apps/wasm's own benchmark builds (`clang --target=wasm32 -O2 -nostdlib`, linked by rust-lld). ctk-c's default, and only, optimization level is `-O1`.

The modules, decoded (README, measured at d32383a):

| benchmark | bytes, ctk-c / clang | functions | wasm instructions |
|---|---:|---:|---:|
| fib | 227 / 363 | 2 / 2 | 59 / 64 |
| sieve | 405 / 799 | 2 / 2 | 148 / 277 |
| matmul | 882 / 1091 | 4 / 2 | 355 / 409 |
| nbody | 1488 / 2570 | 5 / 2 | 510 / 792 |
| mandelbrot | 499 / 666 | 2 / 1 | 160 / 183 |
| fannkuch | 700 / 1714 | 2 / 1 | 302 / 526 |
| sha256 | 1856 / 2134 | 3 / 2 | 759 / 712 |
| chacha20 | 1830 / 1471 | 3 / 1 | 881 / 602 |
| crc32 | 489 / 685 | 3 / 1 | 174 / 224 |
| quicksort | 978 / 1181 | 3 / 2 | 444 / 457 |
| xorshift64 | 216 / 470 | 1 / 1 | 53 / 120 |
| jacobi2d | 967 / 1045 | 2 / 1 | 429 / 373 |
| binary_trees | 589 / 1493 | 4 / 3 | 208 / 456 |

clang's byte counts include two custom sections its linker writes, `producers` and `target_features`, with 74 bytes of contents. clang inlines more, with fewer functions in 10 of the 13 modules, and still emits more WebAssembly instructions in 10 of the 13. ctk-c emits more in sha256, chacha20 and jacobi2d. In chacha20, the benchmark furthest from clang, C1 worked on the instruction count. Once the wider inliner had inlined `load32_le` and `store32_le`, the byte-to-word rewrites took the module from 2,270 to 2,074 bytes. `local.tee` at emission and plain arguments substituted directly into inlined bodies then took it from 1,003 to 881 instructions, against clang's 602.

Compiled to x86-64 by apps/wasm's backend, the static counts from the assembler text are, for the whole module and for each innermost loop:

| benchmark | .s instructions, ctk-c / clang | innermost loops, ctk-c | innermost loops, clang |
|---|---:|---|---|
| fib | 64 / 68 | 12 | 6 12 |
| sieve | 93 / 161 | 5 5 5 13 | 5 6 7 15 19 |
| matmul | 203 / 242 | 9 11 17 28 35 | 5 17 17 19 36 |
| nbody | 284 / 498 | 5 10 20 25 25 62 | 7 19 26 26 69 |
| mandelbrot | 101 / 110 | 10 20 | 38 |
| fannkuch | 176 / 359 | 6 6 9 9 16 17 | 12 |
| sha256 | 431 / 471 | 7 7 9 15 15 15 26 28 42 55 | 6 19 25 32 51 |
| chacha20 | 544 / 405 | 5 8 8 10 13 13 16 21 160 | 19 25 31 157 |
| crc32 | 116 / 146 | 7 13 13 15 | 21 25 62 |
| quicksort | 260 / 262 | 5 5 11 13 17 17 | 5 5 11 21 25 31 |
| xorshift64 | 48 / 88 | 18 | 33 |
| jacobi2d | 224 / 197 | 11 16 25 40 40 | 17 18 19 19 33 |
| binary_trees | 166 / 405 | 9 10 | 7 10 10 10 13 13 13 |

ctk-c's native code is the smaller in 11 of the 13; chacha20 and jacobi2d are the exceptions. A loop is a **natural loop** of a function's control-flow graph, rebuilt from the `.s` (blocks, dominators, back edges). C1 introduced that count after finding that the first rule, a label and a later backward branch to it, was wrong in both directions for chacha20. The first rule showed a 177-instruction loop for ctk-c and no loop that large for clang. By the natural-loop count, chacha20's round loop is 160 instructions in ctk-c's code against 157 in clang's, and counting by hand found 46 and 39 stack accesses among them. The round loop compiled by the same backend from the two modules therefore differs in size by about 2 %.

These tables were measured at d32383a, before phase 3 (the optimizer: unrolling, folded addresses, merged checks) was merged into `ctk-008/c`. After the merge, the coordinator found the instruction counts changed by phase 3's unrolling. It gives three: sha256 696/1,021, chacha20 719/552 and jacobi2d 414/321. The README's tables were not remeasured.

## 11. What remains

The README ranks the known gaps by how much they limit what compiles:

1. **Variable-length arrays** are refused (c-testsuite's 00207, 17 torture tests), and so are `_Complex` (21), GCC's vector types (43), nested functions (12) and inline assembly (69).
2. **No `setjmp`/`longjmp`**, no signals and no threads. Files live in memory only, because the WASI hosts give a program no directories.
3. **Qualifiers are not part of types.** Assigning a `const` object is an error, but converting `const T *` to `T *` passes silently, `_Generic` cannot tell `const int *` from `int *` (00219), and `__builtin_types_compatible_p` ignores qualifiers. `volatile` is not tracked, so the word rewrites can merge byte accesses to a `volatile` object.
4. **`goto` and labels inside a statement expression** are refused (00213).
5. **ABI differences from clang**: `long double` is `double`, a struct of one scalar is passed by pointer, and a struct through `...` is copied by value. ctk-c and clang objects cannot be linked together.
6. **Bit-fields wider than `int`** compute in their declared type, not in the field's width as GCC does (three torture tests).
7. **A call through a function pointer of another type traps**, where native code often gets away with it (pr67037).
8. **The optimizer is small**: folding, peepholes and inlining of straight-line leaf functions. There is no common subexpression elimination, no loop-invariant code motion, no unrolling and no promotion of address-taken scalars to locals.
9. **Some math functions are 2 to 3 ulps off at worst**: asin, acos, acosh, atanh.

The design document adds two open questions for the next phase: whether apps/wasm's RV32 path accepts `memory.copy`, `memory.fill` and the saturating truncations, which ctk-c emits and clang's default CPU does not; and a struct-copy size below which loads and stores beat `memory.copy`, to be measured. The coordinator's list for the next phase is the RV32 path (phase 5's backend, on the emulator and the board), module quality against clang through our own backends, qualifiers in types, and VLAs.

That next phase, **C3, is in progress**. Its diary (`log/04-diary-rv32-path-and-module-quality.md`) was created at 088134c, with no entries yet. It brings in the RV32 backend and the quality of the modules. This report does not anticipate its results.

## Inconsistencies in the sources

- **Data layout.** The design document says static data is placed "read-only and writable data together, in definition order". `codegen.ts` (and the README) place string literals first, then globals with a non-zero initializer, then zero-initialized globals.
- **The `switch` density rule.** The design document gives "range ≤ 3 × count and ≤ 4096 entries". `switch_` in `codegen.ts` also requires an `i32` controlling value and at least four cases, and allows a range of up to three times the number of values plus four.
- **Benchmark counts after the phase 3 merge.** The README's x86-64 instruction table is from d32383a, before phase 3 was merged. The coordinator's Step 2 gives different counts after the merge (sha256 696/1,021, chacha20 719/552, jacobi2d 414/321), and the README was not updated.
- **The library's size.** The README and the design document say "about 3,600 lines". `apps/c/libc/src` holds 3,711 lines at 088134c, plus 500 lines of headers.
- **The count of torture fixes.** `tasks.md` says "9 wrong-code bugs fixed" in the torture work. C2's diary, Step 7, lists eight fixes (covering ten tests). The design document's list has nine entries, but it includes the register-allocator fix, which the library tests found before the torture run, and leaves out the c-testsuite fixes.
- **The `mode` attribute.** The README's list of refused attributes includes `mode`. C2's diary (Step 8) implemented it for integer and enum types, and `withMode` in `sema.ts` refuses only the other cases.
- **`_Atomic`.** The README lists `_Atomic` as refused. The parser refuses the `_Atomic(T)` specifier but accepts `_Atomic` as a qualifier, which, like every qualifier, sema then drops.
- **malloc's lists.** The comment and the diary say 160 segregated lists. `NBINS` is 160, but `bin_of` reaches index 151 at most (64 classes below 1 KiB and four per power of two from 2^10 to 2^31), so 152 are used.

## Open questions

- How much does the dispatch-loop scheme cost natively? A function with one `goto` becomes one WebAssembly loop with a `br_table`, and apps/wasm's loop optimizations from phase 3 see that loop rather than the C loops. Nothing in C1 or C2 measured it.
- Should `_Generic` with qualified controlling types be refused, as the coordinator suggests, until qualifiers are part of the types? 00219 is the one silently wrong result in c-testsuite.
- Does apps/wasm's backend share the two loads of `SQUARE(a[i])`, or would ctk-c need its own common subexpression elimination?
- The six deviations from clang never matter inside ctk-c's own world. Would any of them matter if C3 or a later phase links ctk-c's library with clang-compiled code?

## Near-term next steps

From the sources, in the order they give:

- **C3**: the RV32 path through apps/wasm's RV32 backend, on the emulator and the board; module quality against clang through our own backends.
- Qualifiers in types (00219, builtin-types-compatible-p), then VLAs (00207, 17 torture tests), the largest unsupported C feature.
- asin and acos in double-double, if anyone needs better than 3 ulps.

## Key points

- A C compiler that targets WebAssembly must put every addressable object in linear memory, because WebAssembly's locals and call stack have no addresses. ctk-c keeps all other scalars in locals and gives each function that needs one a frame on a stack in linear memory, below `__stack_pointer`.
- Aggregates never travel as values. Struct arguments are pointers to caller-made copies, struct results go through a hidden first pointer (sret), and variadic arguments sit in a buffer whose address is the last parameter.
- Structured C maps directly onto blocks and loops: rotated loops, and a `switch` as a `br_table` into nested blocks, with fallthrough for free. `goto` uses basic blocks laid out in a dispatch loop, where only backward jumps pay for the `br_table`, and `--goto-all` lets every test check that scheme.
- Exact formatting and correct rounding require integer arithmetic. Producing digits by multiplying a double by 10 gets 17 significant digits wrong for 64 % of random doubles, so printf and strtod compute with multi-word integers.
- Two oracles, clang for the compiler and gcc + glibc for the library, plus two outside corpora and three independent engines, found about a dozen wrong-code bugs, including one in the shared register allocator. Every remaining failure is explained, and refusing features that would otherwise be silently miscompiled keeps the pass count honest.

## Project files

- `apps/c/src/`: `lex.ts`, `pp.ts` (preprocessor), `parse.ts`, `ast.ts`, `types.ts` (types, layouts), `sema.ts`, `tast.ts` (typed tree), `link.ts` (the linker), `wir.ts` (the wasm tree IR), `codegen.ts` (storage, calls, varargs, loops, `switch_`, `lower`, `cfgBody`, data, table), `opt.ts` (`fold`, `peepRules`, `combineStores`, `optimize`), `inline.ts`, `emit.ts` (`emitFunc`, `locOf`), `encode.ts`, `wat.ts`, `index.ts` (`compile`, `compileProgram`), `wasi.ts` (`runWasi`), `native.ts`, `wazero.ts`, `host.ts`, `cli.ts`.
- `apps/c/libc/src/`: `crt1.c`, `__libc.h`, `malloc.c`, `printf.c` (`exact_digits`, `round_digits`, `fmt_float`), `strtod.c` (`nearest_`, `cmp_x`), `math.c`, `stdio.c` (streams, the in-memory file system), `scanf.c`, `stdlib.c`, `string.c`, `builtins.c`; `apps/c/libc/include/` (with `setjmp.h`); `apps/c/include/` (freestanding headers).
- `apps/c/native/wasi-host.c`; `apps/c/tools/wazero-run/main.go`.
- `apps/c/test/`: `programs/` (C1's programs, clang's outputs), `libc/` (the library's programs, glibc's outputs), `link.test.ts`, `native.test.ts`, `wazero.test.ts`, `compile.test.ts`, `pp.test.ts`, `bench.test.ts`.
- `apps/wasm/src/backend/common/regalloc.ts` (`spillNode`, `paramSpillable`, `spillParam`) and `apps/wasm/test/regalloc-edges.test.ts`: the shared fix, 8f0b862.
- CTK-008 ticket (`ttmp/2026/12/05/CTK-008--…`): `design-doc/01-c-to-webassembly-on-the-toolkit.md`; `log/01-diary.md` (coordinator, Steps 1–3), `log/02-diary-front-end-and-code-generation.md` (C1, Steps 1–6), `log/03-diary-libc-wasi-and-conformance.md` (C2, Steps 1–10), `log/04-diary-rv32-path-and-module-quality.md` (C3, empty); `tasks.md`; `scripts/01-diff-clang.ts`, `02-expected-from-clang.ts`, `03-bench-checksums.ts`, `05-bench-native.ts`, `10-libc-expected.ts`, `11-corpus.ts`, `12-c-testsuite.ts`, `13-gcc-torture.ts`, `14-libc-clang.ts`, `15-math-accuracy.{ts,c}`; `various/libc-stress.c`.
- This report's own scripts, in CTK-006 (`ttmp/2026/12/05/CTK-006--…/scripts/`): `17-ctk-c-scratch.sh` (run ctk-c from a `git archive` copy), `18-naive-float-digits.py`, `19-ctk-c-typed-outline.py`; its diary is `log/08-diary-c-compiler-report.md`.
