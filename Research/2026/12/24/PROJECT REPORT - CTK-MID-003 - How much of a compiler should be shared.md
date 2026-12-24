---
title: "How much of a compiler should be shared?"
aliases:
  - "CTK-MID-003 — The cost of a common intermediate language"
  - "Compiler Toolkit — Designing a shared Mid"
tags: [article, project-report, compiler-toolkit, compilers, intermediate-representation, optimization]
status: active
type: article
created: 2026-12-24
project: compiler-toolkit
repo: https://github.com/go-go-golems/compiler-toolkit
revision: "c7b9f69503350dcb5c44b7f4bc3592ca4100075b"
tickets: [CTK-MID-003]
---

# How much of a compiler should be shared?

An operating system has several tasks ready to run. Its scheduler chooses a task and gives it a period of time on a processor. That period is called a *time slice*. Suppose we give each task a number called its *weight*. Our policy gives a task with weight below 100 one millisecond, a task with weight 100 two milliseconds, and a heavier task four milliseconds.

A **compiler** translates a program written in one language into another form, often instructions for a processor. I took the output of a compiler for this policy and changed one comparison. The altered program passed both the structure check and the type check. It returned the right answers for weights 99, 100 and 101. For the largest possible weight it returned **one millisecond instead of four**.

The mistake was deliberate. It lets us ask a specific question about how to organize a compiler. Which part knows that weights can never be negative? Which part knows how to compare the bits that represent them? If a processor offers several comparison instructions and a file format offers only some of them, who has to decide what to emit? Giving all these jobs to one component makes it harder to reuse. Dividing the work requires saying exactly what each component promises the next one.

[Compiler Toolkit](https://github.com/go-go-golems/compiler-toolkit) is a library for building compilers. Several of its compilers translate their input into a common language called **Mid**. In the twelve days between two snapshots of the project, the number of application projects directly importing code from the Mid package grew from four to fourteen. The set of registered operation names was identical at both ends. What grew, who gained from sharing it, and what should be separated?

> [!summary] The result
> Keep one executable definition of Mid. Let a language decide what its inputs mean and a target decide how to implement each operation. The first change I would try is to let a client build programs without also including the code that optimizes them. In isolated builds of two real clients, removing that dependency saved about 55,000 bytes of JavaScript apiece. Narrowing the package exports alone saved zero. The measured change was an experiment in memory. The proposed package interface remains unimplemented.

**How to read this report.** Sections 1–4 teach the notation through a scheduling policy, a loop and an image filter. Section 5 measures how Mid grew. Sections 6–9 test what can go wrong when compilers share definitions and move programs between them. Sections 10–11 compare the costs and the design choices. To run the three experiments yourself, go to Section 12.

The investigation uses the [December 24 source snapshot](https://github.com/go-go-golems/compiler-toolkit/tree/c7b9f69503350dcb5c44b7f4bc3592ca4100075b) and the historical revisions named below. The examples include the program text, instructions and results, so you can follow them without installing the project.

## 1. One wrong answer that passes two checks

A computer stores a number as a sequence of bits. Each bit has two possible values, 0 and 1. A sequence of 32 bits therefore has 2³² possible patterns. We have to choose what each pattern means. The first comparison in our policy depends on that choice.

Here is the complete function in [the scheduler example](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/scx/examples/weighted.js). It uses a restricted part of JavaScript. The operating system interface expects nanoseconds, of which there are one million in a millisecond. Underscores make the digits easier to read.

```js
function sliceNs(weight) {
  const normal = 100;
  if (weight < normal) return 1_000_000;
  return weight === normal ? 2_000_000 : 4_000_000;
}
```

A **function** is a named calculation. In `sliceNs(weight)`, `weight` is the input and `return` gives the answer back to the caller. The first `return` ends the call immediately when the weight is small. The last line reads “if the weight is equal to `normal`, give two million, otherwise give four million.” We now know the intended answer for every permitted input, independently of any compiler.

### A number and its representation

For an *unsigned* integer the bit on the right contributes 1 when set, its neighbor contributes 2, then 4 and so on. The leftmost bit of a 32-bit integer contributes 2³¹. For a *signed* integer in the two's complement representation that same bit contributes **minus** 2³¹. The other bits keep their weights. A four-bit example makes the arithmetic visible.

| Bits | Unsigned calculation | Signed calculation |
|---|---:|---:|
| `0111` | 4 + 2 + 1 = 7 | 4 + 2 + 1 = 7 |
| `1000` | 8 = 8 | −8 = −8 |
| `1111` | 8 + 4 + 2 + 1 = 15 | −8 + 4 + 2 + 1 = −1 |

The pattern of all ones in 32 bits means 4,294,967,295 unsigned and −1 signed. Both interpretations fit in the same storage. A test of equality between two 32-bit patterns gives the same answer either way. A test of which number comes first need not.

The policy compiler, called **SCX** in the repository after the scheduling extension it serves, admits unsigned weights from 0 through 4,294,967,295. In the tests we can supply the all-ones pattern to a compiled function by passing `-1`. That is a way to carry the bits. At the policy boundary those bits still describe the largest unsigned weight.

### How the compiler records that choice

A compiler's **front end** reads the source, recognizes the parts of the expression and resolves names such as `normal`. A **back end** implements the result for a particular destination, or *target*. A program can pass through several languages internal to a compiler. Each of those languages, together with its rules for forming programs, is an **intermediate representation**, usually abbreviated IR.

In this example, [`compilePolicy`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/scx/src/policy.ts) reads the source without executing it. It associates a value and a possible numeric range with each allowed numeric expression. It has a table relating source operators to Mid operators. Part of the table reads `['<', 'i32.lt_u']`. The input range justifies the final letter `u`. A compiler for unrestricted JavaScript would need much more information before making that choice.

An **operation** tells the compiler what to do, for instance create a constant or compare two numbers. An *instruction* is one use of an operation with particular inputs, called its *operands*. A **type** describes the kind of value a calculation takes or produces. Here is the Mid function printed by the toolkit.

```text
fn sliceNs(%0) {
  entry:
    %1 = i32.const 100
    %2 = i32.lt_u %0, %1
    %3 = i32.const 1000000
    %4 = i32.eq %0, %1
    %5 = i32.const 2000000
    %6 = i32.const 4000000
    %7 = select %5, %6, %4
    %8 = select %3, %7, %2
    ret %8
}
```

Read `%0` as the input and `%1` as a name for the constant 100. A name beginning with `%` refers to a result within this function. It need not correspond to a specific storage location on any machine. In `%2 = i32.lt_u %0, %1`, the word `i32` says that the operands are 32-bit integers. The operator asks whether the left operand is less than the right under unsigned ordering. The comparison returns 1 for true and 0 for false.

The two `select` lines implement both decisions. The condition is **last**. With `select a, b, c` the result is `a` when `c` is nonzero and `b` otherwise. Work from the inside out. First choose between the two longer slices using equality. Then choose whether to replace that answer with the shortest slice. Finally, `ret` gives the result to the caller.

| Weight | `%2` below 100 | `%4` equal to 100 | `%7` inner choice, ns | `%8` returned, ns |
|---:|---:|---:|---:|---:|
| 99 | 1 | 0 | 4,000,000 | 1,000,000 |
| 100 | 0 | 1 | 2,000,000 | 2,000,000 |
| 101 | 0 | 0 | 4,000,000 | 4,000,000 |
| 4,294,967,295 | 0 | 0 | 4,000,000 | 4,000,000 |

This drawing shows a **data dependency**. Each arrow points from a result to a calculation that needs it. The two comparisons use the same input. Neither needs the other's answer. A dependency drawing by itself does not say which comparison the machine will execute first.

```mermaid
flowchart TD
    W["%0 · weight"] --> LT["%2 · unsigned weight below 100"]
    W --> EQ["%4 · weight equals 100"]
    EQ --> ONE["%7 · if equal choose 2 ms, else 4 ms"]
    LT --> TWO["%8 · if below choose 1 ms, else use %7"]
    ONE --> TWO
    TWO --> R["Return time in nanoseconds"]
    style W fill:#e0eeff,stroke:#3565a7,color:#132d50
    style TWO fill:#e1f5ea,stroke:#207055,color:#103a2d
```

Both candidates of a `select` have already been computed. In this example they are constants or the result of another selection. If the source had said “when the index is valid, read the array,” computing both candidates first could read outside the array on the path that was meant to avoid the read. We will need a second way to express a choice when **whether an operation runs** matters.

### Changing just one operation

An **interpreter** follows the operations of a program and performs them directly. Mid supplies meanings for its operations, so we can run this function before generating code for any processor. I copied its body and replaced the unsigned comparison with `i32.lt_s`, the signed comparison. Both operations consume two integers and produce an integer. The altered program passed the toolkit's check that every result is defined where it is used and Mid's check of the applicable typing rules.

Here are the observed interpreter results. Compare the rows for 2,147,483,647 and 2,147,483,648. Why does the answer first change between them? For weights below 2³¹, both readings give the same number. For all weights with their top bit set the signed reading is negative, so the altered comparison always succeeds. There are exactly 2³¹ such patterns. **The changed function is wrong on half the valid inputs**, although the three tests around 100 all passed. The fraction describes the permitted input space. We have no measurement of how often an operating system supplies those weights.

| Unsigned weight | Original, ns | Altered comparison, ns |
|---:|---:|---:|
| 0 | 1,000,000 | 1,000,000 |
| 99 | 1,000,000 | 1,000,000 |
| 100 | 2,000,000 | 2,000,000 |
| 101 | 4,000,000 | 4,000,000 |
| 2,147,483,647 | 4,000,000 | 4,000,000 |
| 2,147,483,648 | 4,000,000 | 1,000,000 |
| 4,294,967,295 | 4,000,000 | 1,000,000 |

A structural checker can tell that an instruction has two available operands. A type checker can establish that both have the proper width. To ask whether the instruction expresses the source rule, we need an independent description of that rule. For this policy we have one. This division of responsibility will matter at almost every boundary below.

## 2. What a common language buys us

Suppose we want the scheduling policy to work in two places. One program will install it as part of a system. Another will let someone change it and try weights before installation. Both must agree about how to compare the weight. We can write a separate implementation for each, or we can resolve the meaning of the policy once and give each consumer the same Mid function.

An **emitter** writes a program in its destination format. The [scheduler's emitter](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/scx/src/emit.ts) writes source code in the C programming language. The first few lines it produced show how a target language can express our choice. The C operator `<` has no unsigned suffix here. The declarations of its two operands supply the interpretation.

```c
static inline unsigned int slice_ns(unsigned int weight) {
  const unsigned int v1 = 100u;
  const unsigned int v2 = weight < v1;
  // Remaining comparisons and choices omitted.
```

Alongside the Mid interpreter, I tried three destinations outside this compiler's usual path. **WebAssembly** (Wasm) is a portable instruction format. A byte is a group of eight bits. A Wasm engine can load a sequence of these bytes and run the functions a program makes available by name. **RV32** is the 32-bit form of the RISC-V processor architecture. An emulator reads the target program and models what those instructions do. A **Java Virtual Machine** (JVM) executes instructions stored in Java class files. Compiler Toolkit can write a limited set of these instructions. In the diagram, each arrow shows a translation or an execution step.

```mermaid
flowchart LR
    S["Policy front end"] --> M["One Mid program"]
    M --> I["Run the Mid interpreter"]
    M --> W["Write Wasm bytes"]
    W --> H["Run in the host engine"]
    M --> R["Build an RV32 image"]
    R --> E["Run the emulator"]
    M --> J["Write a JVM class"]
    J --> U["Unsigned comparison unsupported"]
    M --> C["Write unsigned C source"]
    style M fill:#e0eeff,stroke:#3565a7,color:#132d50
    style U fill:#ffede0,stroke:#ab592a,color:#56220f
```

For the original policy the Mid interpreter, Wasm engine and RV32 emulator agreed on 0, 99, 100, 101 and the unsigned maximum. The [class writer](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/jvm/src/index.ts) reported `unsupported JVM operation i32.lt_u in sliceNs`. That is an accurate statement of the writer's current capabilities. It makes no claim about what a more elaborate Java compiler could implement. Silently emitting signed comparison here would reproduce the mistake in Section 1.

The study also included a function that chooses its jump destination at runtime and two functions that test whether an arithmetic result fits. Sections 6 and 9 develop those examples. Together with the policy they gave 21 input cases. Each of the three execution paths matched the expected answer on all 21. For two more processor architectures, x86-64 and AArch64, the back ends produced **assembly**, text that names machine instructions. I inspected the transformations before emission. I did not run that assembly.

### The arithmetic of reuse

If three front ends each translated directly to four targets, full coverage would require twelve translation paths. If all three can express their meaning in a common language understood by all four targets, there are three translations into it and four out. The calculation is `3 × 4` versus `3 + 4`. It counts interfaces in an idealized design. It says nothing about how difficult each is, how many combinations the project actually supports or how many end-to-end tests we still need.

For the second design to work, the shared form must record every distinction on which the targets depend. Recording just “less than” loses information. Recording “unsigned 32-bit less than” suffices for this policy. Recording “a low-weight task” would require unrelated back ends to learn about the source policy. One useful test of the design is whether an author of a new back end can implement the necessary behavior without learning what a task is.

### Build one function without a source language

The toolkit lets a caller construct a function directly. The following example is complete JavaScript for the source checkout. It builds `twice(x)`, checks its structure and types, then runs it. The bracket syntax in `b['i32.add']` accesses a method whose name contains a period.

```js
import { tk } from '@go-go-golems/compiler-toolkit'
import { mid, verifyMid } from '@go-go-golems/ctk-mid'

const m = mid.program()
const i = m.declare('twice', ['i32'], ['i32'])
m.exportFunction('twice', i)
m.define(i, (b, x) => b.ret(b['i32.add'](x, x)))

const p = m.finish()
p.ir.apply(tk.std.verifySSA)
p.ir.apply(verifyMid)
console.log(p.ir.run('twice', [21]))  // [42]
```

The **signature** of a function describes the types of its parameters and results. `declare` registers the function with that signature and gives the function a number. `exportFunction` makes the function available to a caller under a name. `define` supplies a description of its body. Its argument `b` is a **builder**, an object whose methods record operations in a function. The function passed to `define` receives a representation of the as-yet unknown input `x`. The addition is recorded during construction. It takes place when the interpreter later runs the function. The interpreter returns an array because a function can return several values.

The toolkit uses similar names for its definitions, the tools that build programs and the programs themselves. A **module** collects functions and the information needed to use them together. In the example `p` is the finished program. Here is how to find the relevant part of it.

| Name in the checkout | What the object contains | What to ask it |
|---|---|---|
| `tk` | Toolkit machinery available to different compilers | How do I create an IR or check the structure of a function? |
| `Mid` | A particular language definition with operations, types and evaluators | What does integer addition mean? |
| `mid` | A convenience object that combines construction and optimization services | How do I start a program or choose a plan? |
| `p.ir` | A module of actual function bodies | Which operations occur in this program? |
| `p.ir.ir` | The definition used to build those bodies | Was this module built with the standard `Mid` object or a private extension? |
| `p.module` | The description of signatures, imports, exports, memories and tables | Which function number is visible to an outside caller? |

Compiler Toolkit uses *module* in two related ways. The toolkit module owns the bodies. A Wasm-style module descriptor carries external information even for a program built directly in JavaScript. A [`MidProgram`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/program.ts) pairs them with a selection of features and an optional description of profiling counters. An *import* refers to a function or other resource supplied from outside the module. An *export* makes a resource visible by name.

The addition above needs only its two inputs. Reading memory needs an instance of memory. Calling an imported function needs the host to supply a function. The [`MidRuntime` interface](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/runtime.ts) lists services used when interpreting operations that depend on such state. Saying an IR is *executable* means we have a way to give its operations behavior in the right environment. It does not imply that every program can run in an empty one.

## 3. When the same instruction executes twice

The policy computed all its values in one straight sequence. Many programs must choose the next operation dynamically or run one part several times. To see how a shared IR represents that behavior, take an array of two integers containing 1 and 2. The following C program adds them. An array stores elements consecutively, and the first element has index zero.

```c
int sum(int *a, unsigned n) {
  int s=0;
  for(unsigned i=0; i<n; ++i) s+=a[i];
  return s;
}
int input[2]={1,2};
int main(void){return sum(input,2);}
```

In the source, `s` starts at zero and is assigned a new value on every iteration. In `for(unsigned i=0; i<n; ++i)`, `i` begins at zero. The loop continues while `i` is less than `n` and advances `i` by one each time. The expression `a[i]` selects the current element, and `s+=a[i]` adds it to the running sum. Where does the compiler record the value of `s` that is current at each step?

### A block has inputs

A **basic block** is a sequence of instructions entered at its beginning and ending with an instruction that decides what happens next. The last instruction is called a **terminator**. It may return to the caller, jump to a particular block, or choose a successor according to a condition. The blocks and the possible transitions between them form the **control-flow graph**. An arrow here means “execution may continue at this block.” In the first drawing an arrow meant “this calculation needs that result.”

The [C compiler](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/c/src/index.ts) had the definition of `sum` and the constant length 2. In the result for this example, the loop sits in `main`. A separate check for length zero would be unnecessary for this particular call. The following drawing abstracts the addresses and keeps the two changing values.

```mermaid
flowchart TD
    A["Entry"] -->|"sum = 0, index = 0"| B["Loop receives sum and index"]
    B --> C["next sum = sum + input at index"]
    C --> D["next index = index + 1"]
    D --> Q{"Next index below 2?"}
    Q -->|"yes · pass both new values"| B
    Q -->|"no"| R["Return next sum"]
    style B fill:#e0eeff,stroke:#3565a7,color:#132d50
    style R fill:#e1f5ea,stroke:#207055,color:#103a2d
```

Here is the actual output. You can read the control transfers first, ignoring all instructions between `%8` and `%16` on the first pass.

```text
fn main() {
  entry:
    %3 = global.addr input.7 @1024, size=8
    %4 = i32.const 2
    %10 = i32.const 0
    jump sum.loop1.i2(%10, %10)
  sum.loop1.i2:
    %7 = arg
    %8 = arg
    %13 = i32.const 2
    %14 = i32.shl %8, %13
    %15 = ptr.add %3, %14 inbounds
    %16 = i32.load %15 align=4
    %17 = i32.add %7, %16, nsw=true
    %18 = i32.const 1
    %19 = i32.add %8, %18
    %20 = i32.lt_u %19, %4
    br %20, sum.loop1.i2(%17, %19), entry.r3()
  entry.r3:
    ret %17
}
```

The initial `jump` passes two zeroes to the loop. The `arg` instructions bind them to `%7` for the running sum and `%8` for the index. Memory here is a sequence of bytes numbered from zero. The number identifying a byte is its **address**. A pointer is a value used to locate data in memory. The first array element starts at address 1024. Each integer occupies four bytes. Shifting the index left by two binary places, `i32.shl`, multiplies it by four for these indices. The pointer addition computes the address and `i32.load` reads its contents. The annotations `inbounds` and `nsw` describe promises about the pointer and the sum. We will examine the use of such promises in Section 6. The additions compute the new sum `%17` and the next index `%19`. The final `br` tests `%20`. When it is nonzero, the next visit to the loop receives `%17` and `%19`.

| Visit | `%7` sum | `%8` index | Address | `%16` read | `%17` next sum | `%19` next index | Next block |
|---|---:|---:|---:|---:|---:|---:|---|
| First | 0 | 0 | 1024 | 1 | 1 | 1 | Loop |
| Second | 1 | 1 | 1028 | 2 | 3 | 2 | Return |

The table is a hand trace. I also compiled this program into Wasm and executed its exported `main`. It returned 3.

### One definition can have many executions

In the printed function every numbered value has exactly one place where it is defined. This property is called **static single assignment** (SSA). The word *static* refers to the program as written. `%17` has one definition and produces two different results during this run. Each time the loop is entered, its parameters receive the arguments supplied by the incoming jump. No instruction needs to modify a previous definition of `%7`.

Using a value safely requires more than uniqueness. Every route from the function entry to a use must pass through the definition first. This is called **dominance**. The return in this particular function can refer directly to `%17` because every path to the exit passes through that addition. If the entry could also skip the loop, `%17` might never have been calculated. An exit with its own parameter could then accept zero from the entry or the final sum from the loop.

When translating source variables, the compiler has to discover which blocks need parameters. A backward jump may arrive after the compiler has already begun building the block. The toolkit's [`VariableSsa`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/std/ssa.ts), adapted to Mid by [`SsaBuilder`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/ssa.ts), can leave a parameter incomplete while a block is open. **Sealing** the block tells the builder that the set of incoming edges is complete. It can fill the missing arguments and simplify a parameter if the incoming values agree. The same idea of passing values as block arguments is illustrated in the [MLIR language reference](https://mlir.llvm.org/docs/LangRef/#blocks).

A useful place to see why a compiler needs both explicit parameters and automatic construction is the [JVM importer](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/jvm/src/index.ts). The instructions stored in a class file are called *bytecode*. They operate on an *operand stack*. An addition takes the two most recently pushed numbers off that stack and pushes their sum. Bytecode also has separate numbered local variables. The compiler knows how many stack values cross an edge. It can pass them in order. Which definition of a local variable arrives at a read depends on the paths leading to that instruction.

```text
Create an entry for the function's parameters.
Create a label for each bytecode block, with inputs for its stack.
Jump from the entry to the label at bytecode position zero.

For each block
    start with the stack passed to its label
    a local read asks the SSA builder for the current definition
    an add takes two values off the stack and pushes its result
    a branch passes the remaining stack to each possible successor

Seal the labels once all jumps are known.
```

The distinct entry matters because bytecode can jump back to its first instruction. It must not repeat the setup that takes the initial parameters from the caller. This is the first example of an important division of labor. The importer knows what a bytecode stack and a local variable are. The common builder knows how to represent the point where different definitions meet.

## 4. Why an image compiler waits before it builds a loop

An engineer who has just implemented a reliable way to build loops may want to translate every source program to loops as early as possible. The image compiler gives us a way to test that instinct. I compared three ways it can compute the same pixels. The best place to compare them is a stage where we can still say what a row of pixels is.

Consider an input with six rows of six pixels each. Each pixel holds a number from 0 through 255 in one byte. For each possible three-by-three square, we want the sum of the nine numbers in it. There are four horizontal starting positions and four vertical starting positions. The result has four rows and four columns. Here is the input I used. The brackets mark the first square.

```text
[ 0   1   2 ]  3   4   5
[ 6   7   8 ]  9  10  11
[12  13  14 ] 15  16  17
 18  19  20   21  22  23
 24  25  26   27  28  29
 30  31  32   33  34  35
```

The first sum is 63. The next square down drops the top row and includes 18, 19 and 20. Its sum is 117. These two squares share six input values. We can give names to three-pixel horizontal sums and then add three of them vertically. Let `P` denote the horizontal result and `F` the final one. The following pseudocode uses row first and column second.

```text
P(y, x) = input[y, x] + input[y, x+1] + input[y, x+2]
F(y, x) = P(y, x) + P(y+1, x) + P(y+2, x)
```

For column zero, `P(0,0)` is 3, `P(1,0)` is 21, `P(2,0)` is 39 and `P(3,0)` is 57. Both 21 and 39 contribute to the first two outputs. The third output also needs 39. If we compute each horizontal sum once, it needs to remain available until its last use.

| Output row | Horizontal rows needed | New row after the first output | Old row that can now be overwritten |
|---|---|---|---|
| 0 | 0, 1, 2 | Initially fill 0, 1, 2 | None |
| 1 | 1, 2, 3 | 3 | 0 |
| 2 | 2, 3, 4 | 4 | 1 |
| 3 | 3, 4, 5 | 5 | 2 |

This is enough information to separate an **algorithm** from a **schedule**. The equations determine which numbers to add. The schedule determines when those additions run and how long to store their results.

- **Inline** expands the formula for `P` at each use. The sixteen output pixels ask for three horizontal sums each. The work is `16 × 3 = 48` horizontal evaluations, with no intermediate array.
- **Store all rows** computes the entire `P` array once. It has six rows of four elements. For an arbitrary byte image, three pixels can sum to `3 × 255 = 765`, too much for one byte. The compiler uses two bytes per horizontal result. The array takes `6 × 4 × 2 = 48` bytes for 24 evaluations.
- **Keep three rows** computes the same 24 values and reuses the storage of rows whose last use has passed. It needs `3 × 4 × 2 = 24` bytes. The generated program also has to determine which storage row currently corresponds to a logical row.

The image compiler offers a **direct evaluator** that performs the operations specified by a plan and counts the work. I ran it for each schedule. I compared every output pixel with a separate loop that summed each square directly. All sixteen agreed for all three schedules. I then asked for the corresponding Mid programs and counted the values written in them, including parameters, control transfers and the input/output helper.

| Schedule | Horizontal evaluations during this run | Temporary bytes | Mid blocks in the program | Mid values in the program |
|---|---:|---:|---:|---:|
| Inline | 48 | 0 | 21 | 146 |
| Store all rows | 24 | 48 | 27 | 161 |
| Keep three rows | 24 | 24 | 33 | 266 |

The last program contains more written operations and performs half the horizontal evaluations of the first one. Those statements concern different quantities. A loop written once can execute many times. Likewise, a smaller array can cost additional calculation to address. We did not time the programs. The output check here applies to the **direct evaluators**. The Mid programs were inspected and verified structurally.

### A third kind of graph

The image compiler can give us the evaluation and the Mid program separately because it describes its own work as a **stage graph**. A node in this graph is a product of the compiler. An edge indicates which earlier product it needs. This graph is evaluated while compiling. The control-flow graph of the previous section describes what happens when a compiled function runs.

Here is the stage graph from [`apps/halide/src/browser.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/halide/src/browser.ts) with explanatory labels. The algorithm determines which intermediate pixels the output requires. The requested output shape determines how many such pixels are needed. The **domain** is the rectangle required at each stage. The schedule and the domain together determine the storage plan.

```mermaid
flowchart TD
    K["Filter coefficients"] --> A["Algorithm"]
    A --> D["Required rectangles"]
    H["Output shape"] --> D
    A --> P["Plan for loops and storage"]
    D --> P
    S["Schedule"] --> P
    P --> E["Direct evaluator"]
    P --> M["Mid program"]
    style P fill:#e0eeff,stroke:#3565a7,color:#132d50
    style M fill:#e1f5ea,stroke:#207055,color:#103a2d
```

The toolkit's [stage interface](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/stages.ts) lets a caller request any of these products with `get`. The graph builds the prerequisites of the requested stage. The input buffer belongs to a particular execution. The stage graph describes the computation for a particular shape and schedule.

```js
import { compile } from './apps/halide/src/browser.ts'
const stages = compile({ width: 4, height: 4 }, { kind: 'rolling' })
const plan = stages.get('plan')
const pixels = Uint8Array.from({ length: 36 }, (_, i) => i)
const result = stages.get('direct')(pixels)
const program = stages.get('mid')
console.log(result.output[0], result.producerEvaluations, result.scratchBytes)
console.log(program.ir.fns.length)
```

This printed `63 24 24` and then `2`. That is the first output pixel, the horizontal evaluation count, the temporary storage in bytes and the number of Mid functions.

A **lowering** translates from one representation to another while resolving some decisions. Here [`schedulePlan`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/halide/src/plan.ts) assigns rows, and [`lower`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/halide/src/mid.ts) turns that plan into loops, addresses and calls. A **pass** is a procedure that examines or transforms a program. After that translation a general-purpose pass sees pointer arithmetic and branches. To recover how much reuse exists between two squares, it would have to derive facts that the scheduler already knew.

### What should stay outside the shared form?

The example supplies a criterion for retaining a separate representation. Ask which decision would be harder to make if the program were immediately expressed in the next language. A different print format or an extra view of a function can often be just a stage. A representation that records a distinct set of valid transformations has a stronger reason to exist.

| Owner | Decision that still needs local information | What can be shared afterwards |
|---|---|---|
| [C front end](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/c/src/index.ts) | Which source objects exist, where their data lives and what access assumptions are justified | Arithmetic, typed memory accesses, calls and scalar optimization |
| [JavaScript compiler](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/js/src/whole/session.ts) | When a value needs its general runtime representation and when the compiler can use a machine number | Lower-level tests, arithmetic, branches and machine code generation |
| [Datalog](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/datalog/src/mid.ts) | How a query combines rows of relations and which inputs change | Loops, reads, writes and calls after choosing a plan |
| [Prolog](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/prolog/src/compile.ts) | Which choices remain to be tried if a goal cannot be satisfied | Control flow implementing that search |
| [Image compiler](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/halide/src/plan.ts) | Which producer rows must remain available | Indexed memory operations and loops |
| [RV32 back end](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/rv32/legal/ir.ts) | Which values need several machine words and which target operations are valid | Graph construction and checking, plus shared instructions with the same meaning |

Another possibility is to reuse the toolkit without using Mid for the main computation. The [query compiler](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/query/src/lower.ts) distinguishes a logical query from a plan for evaluating it. The [tensor compiler](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/tensor/src/schedule.ts) describes how the operations on multidimensional arrays are distributed in a kernel, a function run by many threads in parallel. Both can use common tools for representing, transforming or inspecting programs. The image example tells us why the ability to create several IRs can be as valuable as a shared IR.

## 5. How much complexity have we actually added?

There are several ways a compiler can become harder to maintain. A new operation can require changes in every consumer. A new client can depend on an old detail no one knew was public. A new optimization can make the package larger even if it changes nothing about the programs clients can write. Each question needs a different measurement.

An [earlier audit of Mid](../12/ARTICLE%20-%20How%20much%20of%20Compiler%20Toolkit%20depends%20on%20Mid.md) asked which parts of Compiler Toolkit depended on it. I repeated a source census across five revisions, loaded each revision's language definition with its own version of the toolkit, and then counted operations in twelve concrete programs. This gives us three different populations. One is the code people maintain, another is the language available to programmers, and a third is the instructions the selected programs actually used.

### The package and the definition grew at different rates

A software **package** groups code that clients can import and use. Mid is one package inside the repository. Its implementation language, TypeScript, lets authors attach types to JavaScript. For this count a source line is a physical line of tracked TypeScript under `packages/mid/src`, including blank lines and comments. A registered name is a distinct operation kind returned by the definition's `ops()` collection. I used snapshots related by ancestry so that the comparisons follow actual project history. The dates come from the commits.

| Revision | Files | Lines in package source | Lines in `ir.ts` | Registered names |
|---|---:|---:|---:|---:|
| [Dec 6 · `618c13fc`](https://github.com/go-go-golems/compiler-toolkit/commit/618c13fce916a251e7c9d4267dfb09b165042d09) | 16 | 4,396 | 544 | 215 |
| [Dec 12 · `91b6357c`](https://github.com/go-go-golems/compiler-toolkit/commit/91b6357c4f5b6216c66d0046ebe2f3a854ab7822) | 38 | 11,869 | 822 | 241 |
| [Dec 14 · `a2ec1afe`](https://github.com/go-go-golems/compiler-toolkit/commit/a2ec1afe9d56279ea9ba80e2044a9f891e3184b9) | 41 | 12,110 | 823 | 241 |
| [Dec 23 · `6acc62cd`](https://github.com/go-go-golems/compiler-toolkit/commit/6acc62cdfe7a657ab84f9cd5ba02212395367425) | 44 | 12,310 | 823 | 241 |
| [Dec 24 · `c7b9f695`](https://github.com/go-go-golems/compiler-toolkit/commit/c7b9f69503350dcb5c44b7f4bc3592ca4100075b) | 45 | 12,492 | 823 | 241 |

The first interval did add language features. The early definition was named `wasm`. In the next snapshot the definition was named `mid` and had gained 26 names. Seven concern exceptions. Eight describe pointers, addresses and storage for local work. Five concern overflow, where a mathematical result does not fit, or the high bits of a product. Three convey information for specialization, which generates code for known inputs. One records an additional constraint on a value. The last two are forms of *tail call*, where the called function returns directly to the caller's caller.

From December 12 to December 24 the package gained 623 lines. **Every sampled set of names from December 12 onwards was identical.** Comparing the names can detect a replacement that a count would miss. It cannot tell us whether the behavior of each operation stayed the same, or what changed between samples.

Where is the code? I assigned each of the 45 files to a single responsibility according to its path and combined related groups below. This is a maintenance classification, not a proposed set of separately installable packages.

| Responsibility at the final snapshot | Physical lines |
|---|---:|
| Operation definition | 823 |
| Numeric, vector and runtime behavior, assumptions about values | 1,094 |
| Module format and instruction descriptions | 681 |
| SSA construction, verification, value analysis and text exchange | 746 |
| Program construction, control and function references | 313 |
| Conversion to accepted forms and the package entry | 391 |
| Optimizer, its schedule and supporting code | 5,596 |
| Specialization and its checker | 1,733 |
| Keeping live references visible, assigning storage and tracing | 577 |
| Profiling and reading counters | 281 |
| Computed jumps and extracting resumable computations | 257 |
| **Total** | **12,492** |

The first six rows sum to 4,048 lines, or 32.4% of the package. They cover a plausible set of maintenance responsibilities for the executable language and its immediate tools. The other 8,444 lines, or 67.6%, are mostly transformations and services. **That is the part worth examining for separable dependencies.** The split is a judgment about ownership. A client that needs a transformation still needs its behavior after the files move.

To account for the recent increase, construction added 313 lines, the file arranging the optimization passes grew by 201, computed jumps added 160 and continuation extraction added 97. That makes 771. The remaining groups shrank by 148 in total. Some of the apparent growth in a group is work that moved there. Counting every change to the package as an increase in the number of language concepts would obscure most of the activity.

### A name can represent several instructions

A *vector* is an ordered group of numbers. Each position is called a lane. For example, `f32x4.add` adds one four-element vector to another, lane by lane. Each element is a 32-bit floating-point number, a representation that can hold fractional values. This style of execution is called **single instruction, multiple data** (SIMD). Four lanes of 32 bits occupy 128 bits. Mid uses an operation named `v128.binop` and stores the shape of the lanes and the arithmetic operation as attributes. In the vector example I found both `f32x4.add` and `f32x4.mul` under that single name.

The [instruction table](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opcodes.ts) has 236 SIMD entries. The Mid definition has 18 names beginning with `v128.`. At the other extreme, the definition also counts `param`, which identifies an input. No one needs to issue a machine instruction called `param` to declare a function argument. The work of implementing a back end therefore cannot be estimated by assigning the same cost to each name.

### Could we shrink Mid to the operations every client uses?

A tempting experiment is to take representative programs, record the names in each and keep what they have in common. I counted the parameters and the operations in each function, including the instructions that transfer control. The last column counts each distinct name once however often it occurs. A program can include support routines generated by its front end.

| Program at the measured boundary | Functions | Blocks | Values | Distinct names |
|---|---:|---:|---:|---:|
| Scheduling policy | 1 | 1 | 10 | 6 |
| Imported JVM method for doubling | 1 | 2 | 5 | 5 |
| C array sum | 1 | 3 | 16 | 11 |
| Image, inline | 2 | 21 | 146 | 17 |
| Image, all rows | 2 | 27 | 161 | 18 |
| Image, three rows | 2 | 33 | 266 | 19 |
| Scalar circuit via Wasm | 1 | 4 | 18 | 14 |
| Vector circuit via Wasm | 1 | 4 | 20 | 13 |
| Datalog paths | 13 | 74 | 472 | 24 |
| Prolog query | 12 | 81 | 361 | 27 |
| Scheme mutual recursion | 84 | 1,215 | 9,239 | 67 |
| Elixir demo | 49 | 371 | 2,525 | 32 |

The programs are deliberately small examples of different tasks. The circuit cases start from a function calculating `x × x + 1`. They count the programs obtained by reading the emitted Wasm back into Mid. The Datalog case starts with two links, from a to b and b to c, and asks which points can be reached from one another. The Prolog case asks for answers to a predicate with two facts. The Scheme [mutual recursion example](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/scheme/examples/01-mutual.scm) and the [Elixir demo](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/elixir/examples/demo.json) include their support code. The sample was chosen to exercise different interfaces. It does not measure how often each operation occurs in deployed code.

The [operation count matrix](_assets/ctk-mid-003-operations.tsv) has one row for each registered name and one column per example. Read across a row to ask how many programs contain that operation. The following three tests on the numbers reproduce the main observations.

```text
any column above zero         → 82 names in at least one example
every column above zero       → 2 names in every example
only the Scheme column above zero → 30 names used only there
```

The **intersection** contains names found in every column. The **union** contains names found in at least one. The two common names were `i32.const` and `ret`. One can build a function returning a constant with these two. One cannot implement even the policy in Section 1 with them. Leaving out Scheme alone reduces the union from 82 to 52. Conversely, a transformation can create an operation that appeared in none of the original programs. Even the **stage** matters. For example, `legalizeMid` prepares a program by translating some operations to simpler forms. On a copy of the C example this removed `global.addr` and `ptr.add`, reducing its name count from eleven to nine.

A useful common language needs a rule for what each transformation may receive and what it may produce. The observed intersection cannot supply that rule.

### More clients, few changes to the shared definition

A **dependency** arises when one component relies on another. An import of a value, such as a function called at runtime, is one visible dependency. A TypeScript type can also constrain a caller even though the compiler erases the type before JavaScript executes. I counted these separately.

At each of two revisions I inspected tracked TypeScript in the `src` directory of each project under `apps`, `packages`, `os` and `logic`, plus `apps/gb/compiler`. A root in this count means one such project, for example `apps/c`. I parsed static imports and re-exports after removing TypeScript syntax and separately scanned for type-only declarations. Files with both count in the value column. This misses indirect users, dynamic import choices and projects outside those roots. Application roots include tools such as the interactive Workbench.

| Population or observation | Dec 12 | Dec 24 |
|---|---:|---:|
| TypeScript files in scope | 396 | 923 |
| Roots with a direct Mid value import | 5 of 14 | 21 of 40 |
| Application roots with such an import | 4 of 9 | 14 of 25 |
| Files with a Mid value import | 68 | 120 |
| Files with only a Mid type import | 17 | 39 |
| Written calls to `tk.ir` | 21 | 27 |
| Written calls to `tk.graph` | 3 | 24 |

The changing denominators matter. The project added many applications. Four to fourteen is an increase in the number of direct dependents, while the proportion went from about 44% to 56%. A written call can be inside a factory that creates many definitions. A written `tk.graph` call can build an inspection view. Neither count is a census of independent languages.

In the last snapshot, 17 roots directly imported `mid`, 15 imported `verifyMid`, 11 imported `MidControl` and seven imported `SsaBuilder`. Four imported `keepGcRoots`, a pass that makes references visible to an automatic memory collector. Section 8 explains when that work is required. Only the C root imported `specializeMid` and `profileMid` directly. Only the continuations package imported `continueAt` directly. That gives us good candidates to inspect for optional use. A service with one importer can still depend on many internal operations.

### The cost of a change can be invisible in the name count

I counted each recorded change in Git that was in the December 24 history but absent from the December 12 history. I excluded merges, which combine development branches. That left 516 commits touching source in scope. Of 455 that changed an application, 14 also changed Mid and one changed its definition file. Of 23 changing Mid, four also changed the back end. A commit can change several components for unrelated reasons. These counts measure coordination visible in Git, not time spent by programmers.

A *computed jump* chooses a destination in the code from a value calculated as the program runs. The [change adding computed jumps](https://github.com/go-go-golems/compiler-toolkit/commit/5f3adc77531981eaaa87751923810122f74c74b2) touched ten files in Mid, fifteen in the back end and three in the RV32 package. It did not change the standard definition file. A jump destination that becomes a value can constrain any transformation that duplicates code. A separate extension can therefore impose obligations on the whole optimizer. To see when that happens we need to distinguish several things that are commonly described as combining IRs.

## 6. Five different requests to combine two IRs

Suppose a language team needs an operation to appear in its own compiler and in the standard optimizer. Before adding a feature to either component, ask what already exists. Are we designing the two languages? Have we built one function that contains a temporary instruction? Do we have a complete program with function numbers that must remain consistent? The implementation and the evidence of correctness depend on the answer.

| What we have | What we want | Operation to consider |
|---|---|---|
| A group of reusable instruction definitions | Two languages with some common operations | Install a fragment while defining each language |
| A program that uses a local instruction | Equivalent code in a smaller vocabulary | Replace every use of the local instruction |
| A source graph and a different target definition | A graph satisfying the target's requirements | Lower the source into the target |
| Two transformations that both edit the same program | Independent inputs | Clone the parts they change or rebuild the program |
| Two separately numbered programs | One program with consistent references and storage | Link them, resolving names and locations |

We can try the first two with a small function whose answer we already know. The point of using `twice` is that the arithmetic is easy to prove, which lets us examine the other obligations of an extension.

### Build a definition from parts

The toolkit's [`tk.ir` and `tk.fragment`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/ir.ts) are used before constructing functions. A definition tells a builder which operations it may create and an interpreter how to run them. A fragment describes additions that can be installed in a definition. For example, this is the beginning of the [standard Mid definition](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/ir.ts), shortened to the part that installs fragments.

```ts
tk.ir('mid')
  .use(tk.frag.edges, typeMember, numeric,
       memory, tables, simd, pointers)
// More operations and extensions follow here.
```

The basic control transfers come from the toolkit. Mid adds types, numbers, memory, tables, vectors and pointers. It also registers instructions directly and modifies some inherited specifications. Reinstalling its fragments elsewhere would reproduce only part of the finished language.

One of these finishing steps concerns assumptions. The C loop in Section 3 contained `nsw=true` on an addition. It records a promise that the signed sum will fit. Mid can represent a violated assumption with a special internal value called **poison**. Ordinary pure arithmetic, which calculates a value without changing the outside world, usually propagates poison to its result. An operation that makes a visible change or a branch that needs to test the poisoned condition cannot simply read it as a number. A selection has to observe the chosen value and can leave the other one unused. These rules are implemented in [`facts.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/facts.ts) and the final loop in [`createMid`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/ir.ts#L760-L784).

The function `createMid()` completes that loop before it returns a definition. An operation installed afterwards has to implement the relevant rule itself. This matters even when the extension only doubles a number.

```js
import { tk } from '@go-go-golems/compiler-toolkit'
import { computedGoto, createMid, mid, propagating } from '@go-go-golems/ctk-mid'

const add = tk.fragment('study').define(d =>
  d.op('study.twice', {
    args: 1,
    type: 'i32',
    eval: propagating(([x]) => (x + x) | 0)
  }))

const local = createMid().use(computedGoto, add)
const m = mid.program({ ir: local })
```

The function passed to `define` registers a new operation on the receiving definition `d`. Its name is local to the study. The JavaScript expression `(x + x) | 0` keeps the low 32 bits in signed form. `propagating` gives the operation the arithmetic treatment of poison. `computedGoto` is a second, existing fragment that allows a program to choose the destination of a jump through a value. We will use it shortly.

I built this as an independent definition so the experiment could not change what other compilers mean by `Mid`. The numbers below come from enumerating the operations after each step.

| Construction | Registered names |
|---|---:|
| Standard Mid | 241 |
| Fresh Mid with `computedGoto` | 245 |
| Also use the arithmetic fragment | 246 |
| Use the same arithmetic fragment object again | 246 |

Reusing the same fragment object did nothing the second time. Constructing a second fragment that registered the identical spelling failed with `mid already has op 'study.twice': use .extend('study.twice', { … })`. The proper action in this case was to reuse the first fragment. The `extend` operation deliberately modifies a specification. It cannot decide whether two implementations mean the same thing.

Reversing the order of these two disjoint additions gave the same set of names and the same answers on six inputs. That result is specific to the additions tried. A fragment that inspects or extends an operation installed by a previous fragment plainly depends on order.

### Replace the instruction before its first incompatible consumer

With the builder `m` from above, I supplied a body that uses the private instruction. The code below runs the private program on 21 and saves the bodies in `ir` for the replacement pass.

```js
const id = m.declare('twice', ['i32'], ['i32'])
m.exportFunction('twice', id)
m.define(id, (b, x) => b.ret(b['study.twice'](x)))
const p = m.finish()
const ir = p.ir.clone()
console.log(ir.run('twice', [21]))  // [42]
```

The general SSA check and Mid's own checks accepted the original function. I asked the [Mid text writer](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/serial.ts) to save it and got a precise refusal.

```text
twice: lower private operation study.twice before consuming standard Mid
```

The writer has to produce a document that an ordinary Mid reader can understand. The reader does not have the study fragment. One way to make the function portable is to replace the instruction with its meaning in standard operations. Here is the transformation inside the same definition, often called a *projection* onto the smaller vocabulary.

```text
before                      after
%1 = study.twice %0         %2 = i32.add %0, %0
ret %1                      ret %2
```

```js
for (const fn of ir.fns)
  for (const v of fn.values('study.twice'))
    v.replaceWith(b =>
      b['i32.add'](v.arg(0), v.arg(0)))
```

Here `v.arg(0)` denotes the first input to the private instruction. This pass replaces uses of an old result with a new result, which explains the change from `%1` to `%2`. The transformation is correct for every ordinary 32-bit input because doubling and adding a number to itself yield the same low 32 bits. We also need the two instructions to treat poison alike. The six numerical tests cover 0, 1, 21, −1 and the largest and smallest signed values. They cannot by themselves establish the poison rule.

I wrote the transformed program as Mid text, read it back and ran it. I also emitted a JVM class, imported it back to Mid and interpreted that program. The six answers on both routes were `0, 2, 42, −2, −2, 0`. The last two follow from keeping the low 32 bits of the result. This is a test of the class translator. No Java virtual machine ran in the experiment.

There is a subtle difference between two checks here. [`requireStandardMid`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/verify.ts#L51-L60) inspects the instructions in a function using a private definition. It permits standard names and any additions explicitly accepted by that consumer. The private definition can still register `study.twice` even though no such instruction remains in the program. The generic translator [`tk.lower(from, to, name)`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/lower.ts) checks the **identity of the definition object**. When I specified standard `Mid` as its source, it refused this same projected program. Both definitions had the printed name `mid` but were distinct objects. When building such a translation, supply the actual source definition.

These conventions assume trusted extensions that add operations without changing existing meanings. When it sees the shared `Mid` object, `requireStandardMid` returns immediately. Mutating that shared object to install an experiment could change unrelated compilers and undermine the check. Neither comparing names nor comparing object identities could establish that an arbitrary replacement for addition has the right semantics.

### A jump can constrain other passes

A branch normally identifies its destinations in the instruction itself. In a computed jump, a program holds a value representing a place in code. An interpreter, for example, can obtain the address of the code for its next instruction and jump there. Once a destination has an address, copying the destination raises a new question. Which copy should a previously stored address reach?

The [computed-jump fragment](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/goto.ts) provides labels and transfers. A label supplies a destination associated with a case number. A program using this interface must preserve the label value and keep the mapping from cases to destination blocks consistent. This is a concern of every transformation that can see these operations, including [inlining](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/inline.ts), which can copy a called function into its caller.

I built `twice` again, this time choosing a path using labels. Here is the actual Mid after replacing the private arithmetic operation, with the other extension still present.

```text
fn twice(%0) {
  entry:
    %3 = goto.label 0
    %4 = goto.label 1
    %5 = select %3, %4, %0
    goto %5 [0 -> work(%0), 1 -> stop(%0)]
  work:
    %1 = arg
    %6 = goto.label 1
    %8 = i32.add %1, %1
    goto %6 [0 -> work(%8), 1 -> stop(%8)]
  stop:
    %2 = arg
    ret %2
}
```

At entry, `%5` selects the address for case 0 if the input is nonzero, otherwise the address for case 1. The `work` block receives the input, doubles it, and unconditionally chooses the address of case 1. The `stop` block returns whichever value it received. With input 0 we skip the addition and return 0. With input 21 we execute the addition and return 42.

The ordinary writer now refused `goto.label`. A target-specific pass has another option. It can keep the address if its target supports it or translate the address to an integer case number and dispatch on that number. A **switch** selects one of several fixed destinations by number.

My first test predicted that two jumps would become two switches. The assertion failed with `1 !== 2`. There was just one switch. In this function each site supplies the same data to both possible destinations. [`lowerGoto`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/goto.ts) first joins the sites into a shared block with two parameters, the destination and the data. Only that block needs a computed transfer.

```mermaid
flowchart TD
    E["Entry supplies chosen address and input"] --> D["Shared dispatch receives address and value"]
    D -->|"case 0"| W["Work doubles the value"]
    W -->|"address of case 1 and doubled value"| D
    D -->|"case 1"| T["Stop returns the value"]
    style D fill:#e0eeff,stroke:#3565a7,color:#132d50
```

In the shared block, `%9` holds the destination and `%10` the value to pass. Here `x64` denotes x86-64. These are the resulting terminators for two targets. The AArch64 preparation also created a default block called `no.case` containing `unreachable`. There is no valid input label for that default.

```text
x64
  goto %9 [0 -> work(%10), 1 -> stop(%10)]

AArch64
  switch %9 [0 -> work(%10), 1 -> stop(%10)], no.case()
```

The difference between the two examples is a guide to new extensions. An arithmetic operation with a short equivalent in standard Mid can disappear early. A choice of how to jump may be useful until the target is known. Retaining the latter means reviewing the passes in between, particularly any that [copy loops](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/clone.ts) or [duplicate returns](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/retdup.ts). Making the instruction optional at construction does not make its meaning optional for a pass that encounters it.

## 7. What survives when we move a program?

We have been reading programs from printed instructions. Some of the information a compiler needs is missing from that view. If two printed functions look identical, it is still possible for one to have an unknown type, a wrong function number or a reference into a different module. A general tool for copying graphs cannot know every convention of the language it is copying.

I built a program with three functions. `unused` returns zero. `helper` doubles its input and passes the result to a second block. `run` calls `helper`. Only `run` is exported. The extra block in `helper` lets us check a property that the earlier one-block program did not exercise.

```text
fn unused() {
  entry:
    %0 = i32.const 0
    ret %0
}

fn helper(%0) {
  entry:
    %2 = i32.add %0, %0
    jump done(%2)
  done:
    %1 = arg
    ret %1
}

fn run(%0) {
  entry:
    %1 = call helper(%0)
    ret %1
}
```

The `%1` in `helper` and the `%1` in `run` have different definitions. Their names are local to their functions. Even within `helper` the number order does not give the execution order. The builder reserved the destination's parameter before it created the addition. The jump carries `%2` to that parameter.

### A type outside the instruction

The toolkit represents a block input by an `arg` instruction. Mid stores its type in `ARG_TYPE`, a **side table** mapping a particular value object to its type. If we create a new `arg` object, looking it up in a table keyed by the old object will not find a type. [`typedParams`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/ir.ts) and [`MidControl`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/control.ts) handle this when building typed blocks.

I also marked the receiving block `COLD`. This is a hint that the block is expected to run infrequently. A compiler may use the hint to lay out code. Losing it has a different consequence from losing the type needed to generate code correctly. Here is what survived three ways of moving the same function.

| Property observed | Original | `ir.clone()` | Generic `.same(...)` | Write and read Mid text |
|---|---|---|---|---|
| Structural SSA check | Pass | Pass | Pass | Pass |
| Function index | 1 | 1 | Absent | 1 |
| Module names | Present | Present | Absent | Present |
| Type of the block input | `i32` | `i32` | Absent | `i32` |
| Cold block hint | Present | Present | Present | Absent |

The [module clone](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/function.ts) is appropriate when a second transformation needs an editable version of the bodies. It keeps the same definition object and preserves the annotations we checked. `p.ir.clone()` alone does not copy the separate `p.module` descriptor. When a target changes that too, give it its own copy of the descriptor or rebuild the program from the same inputs.

In the generic translation I asked the toolkit to copy all the relevant operations with their existing spellings. This excerpt shows exactly which cases were included.

```js
const generic = tk.lower(Mid, Mid, 'transfer')
  .same('ret', 'call', 'i32.const', 'jump', 'i32.add', 'arg')
  .run(ir)
```

The result had the expected control flow and the same sequence of instruction names. The translator copied the block annotation. It had no rule to reconstruct the Mid-specific type on a new value or the function and module descriptions. **The SSA check passed because its job is structural.** A later step of a translation could supply the missing information. Feeding the graph straight to a Mid consumer would leave it incomplete.

The [internal text format](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/serial.ts), called `ctk-mid/1`, uses `writeMid(p.module, p.ir)` and `readMid(text)`. In this experiment it carried the function numbers and reconstructed the input type. It omitted the optional hint. The read result does not independently restore the extra feature and profiling fields of a client session. This is a test of the documented exchange between compatible builds using trusted programs. It makes no claim about interpreting arbitrary input text.

### One function can have several numbers

A caller can name a function directly, look it up by an exported name, or use a numbered table slot that contains a function reference. The numbers in these relationships are easy to confuse. We need to distinguish the function's position among functions, the position of its signature in the list of signatures and the position of a reference in a table.

For the initial program there are two distinct signatures. Number 0 takes no arguments and returns an integer. Number 1 takes an integer and returns an integer. Both `helper` and `run` use signature 1. A **table** is a separate array of references used, for example, to choose a function at runtime. I placed a reference to `helper` in slot zero.

```mermaid
flowchart LR
    T["Table slot 0"] --> H["Function 1 · helper"]
    X["Export named run"] --> R["Function 2 · run"]
    R -->|"calls"| H
    U["Function 0 · unused"] --> S0["Signature 0 · no input, returns i32"]
    H --> S1["Signature 1 · one i32, returns i32"]
    R --> S1
    style H fill:#e0eeff,stroke:#3565a7,color:#132d50
    style T fill:#e1f5ea,stroke:#207055,color:#103a2d
```

An imported function occupies a function number but has no body in this program. Imports precede the definitions. With `n` function imports, the definition at local position `j` has function index `n + j`. The descriptor's `funcs` entry at position `j` holds the **signature number** for that definition. The body's `fn.meta.index` holds the **function number**. Inserting an import at the front can move every defined function without changing a single signature.

I added an imported function `ping`, removed `unused` because nothing could call it, and then removed the unused import. At each step I checked the references and executed the resulting Wasm. Here `slot 0` is the function number **stored in** the slot. That slot stayed at position zero throughout.

| After | Function names in order | Helper index | Direct call target | Slot 0 | Export target | `run(21)` |
|---|---|---:|---:|---:|---:|---:|
| Build | unused, helper, run | 1 | 1 | 1 | 2 | 42 |
| Add import | ping, unused, helper, run | 2 | 2 | 2 | 3 | 42 |
| Remove dead definition | ping, helper, run | 1 | 1 | 1 | 2 | 42 |
| Remove unused import | helper, run | 0 | 0 | 0 | 1 | 42 |

The [import insertion](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/instrument/profile.ts) and [removal passes](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/dead.ts) use the [function reference helpers](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/functions.ts). `renumberFunctions` updates definition indices, references on instructions, exports, function constants, the start function and a name map. The caller maintains the relevant lists. Appending a definition is simpler because it leaves earlier function numbers alone.

A test of `run(21)` alone could have missed a stale table reference. This version calls `helper` directly and does not look in the table. That is why a transformation test should inspect the table in addition to comparing the return value.

### An incorrect name after a correct run

I kept the `names` array returned by the builder. Immediately after construction it was the same array as `p.ir.meta.fnNames`. Inserting the import modified that array in place. Removing a function replaced the live array. The original reference was still usable, but it described an earlier state.

```text
After the last edit
builder result, p.names       [ping, unused, helper, run]
current, p.ir.meta.fnNames    [helper, run]
```

A tool that displayed the name at index 1 from the old array would report `unused` for the function the user knows as `run`. That is a reproducible risk for a debugger or an editor. I found no evidence that a shipping application actually gave that diagnosis. The [JavaScript lowering code](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/js/src/lower.ts#L150-L162) already takes a new copy of the current names after pruning.

The smallest improvement is to document when the builder's result is current and to test looking up names after a whole-program change. Read `ir.meta.fnNames` from the program at the stage of interest. Copy it at that moment if the purpose is to preserve history. Even changing the property to fetch the current array on each access would leave previously saved references pointing at the old array.

**Linking** combines independently named or numbered pieces of a program. Even this three-function example required coordinated edits across different objects. With two independent programs we would also have to resolve external names, signatures, table assignments, data addresses, globals, memory and runtime conventions. Combining the operation definitions would address none of those decisions. The [C compiler's linker](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/c/src/link/link.ts) works while it still knows the source-level objects. The experiment above tests edits within one already valid program.

## 8. When may a compiler remove work?

An optimizer is a collection of transformations that try to reduce the cost of a program while preserving the behavior required by the source. What counts as behavior? A return value is one example. Writing memory, calling another function and stopping with a specified error can all be observable even when no instruction reads their results.

Consider a function that takes an address, reads a 32-bit integer there, discards it and returns the address itself. The integer is unused. An optimizer looking only at data dependencies could conclude that the load serves no purpose.

```text
fn read(%0) {
  entry:
    %1 = ptr.fromint %0
    %2 = i32.load %1 align=4
    ret %0
}
```

Under the [Wasm rule for a numeric load](https://webassembly.github.io/spec/core/exec/instructions.html#exec-load-num), a read extending outside memory must **trap**. A trap interrupts normal execution instead of returning a result. Even if every successful read leaves the answer unchanged, deleting the load could turn a required trap into a normal return. The [Mid optimization options](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/util.ts) allow a producer to supply a stronger fact named `memoryUB`. Here `UB` abbreviates *undefined behavior*. In the relevant source model, a program cannot depend on the result of accessing an address outside every object. The optimizer may discard this unused ordinary load when that fact is justified.

I built a module with one Wasm page of initial memory. I optimized the same function twice. With the default assumptions the load remained, as shown above. With the stronger assumptions the result was just this.

```text
fn read(%0) {
  entry:
    ret %0
}
```

| Assumptions supplied to the optimizer | Loads left | Wasm result for address 4 | First address past memory |
|---|---:|---:|---|
| Default | 1 | 4 | Trapped with `memory access out of bounds` |
| `memoryUB: true` | 0 | 4 | Outside the assumed domain, deliberately untested |

A correct comparison uses the permitted inputs of each program. Running the second version on that last address and expecting the trap would test a requirement the second producer did not provide. Conversely, promising `memoryUB` merely to make the first program faster would discard behavior its users can observe.

The [C front end](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/c/src/index.ts#L193-L213) can supply this permission together with information about object addresses and which functions are named by data or tables. The Wasm translator must keep the trapping behavior. Both can reuse the same simplifier. The decision to supply a fact belongs to the component that can justify it.

### A plan decides when to try a change

A correct transformation is not automatically useful everywhere. Moving a calculation outside a loop is beneficial only when its cost and its new position make sense. It also has to be safe on paths that previously skipped it. An **optimization plan** orders passes and specifies the conditions under which to try them.

The [standard Mid plan](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/pipeline.ts) is built using the toolkit's [`Plan`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/plan.ts). I counted 18 named positions in it. Some positions repeat the same kind of simplification after different changes. Some run only if an earlier pass changed a function. The number 18 describes positions in a plan, not a promise to visit every function eighteen times.

For example, *inlining* can replace a function call with the called body. A pointer whose use was hidden behind the call may now be visible inside the caller. A later analysis decides whether an address **escapes**, meaning the optimizer can no longer account for where it is used. We must perform that analysis on the new code. Results computed against the earlier set of calls may no longer hold.

The following is a way to ask which earlier work can be reused when editing a plan. It uses an unmodified input program `p` and a derived plan, so the changes do not alter the shared default. `licm` stands for loop-invariant code motion, moving a calculation out of a loop when its inputs stay the same and it is safe to move.

```ts
const plan = mid.standard.derive('inspect')
const slots = plan.steps().describe()
const owner = mid.replay(p.ir, {})
const first = owner.run(plan)

plan.steps().get('function/licm').disable()
const late = owner.run(plan)

plan.steps().get('module/inline').disable()
const early = owner.run(plan)
```

`steps().describe()` inspects the order without executing the passes. Running an ordinary plan edits the supplied graph. The [replay facility](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/test/opt.test.ts) retains earlier work and returns an editable result for each experiment. The plan separates early module work from a later region of per-function work.

| Run | Edit since the previous run | Earlier regions reused |
|---|---|---:|
| First | None | 0 |
| Second | Disable `function/licm` | 1 |
| Third | Also disable `module/inline` | 0 |

Both sets of memory assumptions gave this sequence with their own replay contexts. Disabling a late transformation preserved the result of the early region. Disabling inlining invalidated that region. The small load example does not even need a loop to test this distinction. I started a new replay context when the assumptions changed because those assumptions affect which earlier work is valid. The numbers describe reuse decisions and give no estimate of elapsed time. A reused region also does not execute its callbacks again. A tool that needs to show the steps that actually ran must distinguish a plan description from an observation of execution.

### Work that must occur even with optimization disabled

A **runtime** is the support code and state available to a program as it runs. Some runtimes automatically free memory that the program can no longer reach. This process, called **garbage collection**, has to preserve objects the program may still use. Suppose a program has a pointer to a live object, calls a function that may run the garbage collector, and then reads that object. At the call the pointer may exist only in a processor register, a small storage location inside the processor that the collector cannot inspect. The compiler may have to make a copy available in a known place. If the collector moves the object, later uses may need the updated pointer.

Such references are called **roots**. [`keepGcRoots`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/gcroots.ts) shares the work of finding and preserving them. The runtime still determines which values are references, which calls may collect and where those references belong. The [Elixir compiler](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/elixir/src/mid/lower.ts#L188-L201) sets up precise roots before its selected plan. The [C compiler](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/c/src/index.ts#L193-L213) can preserve calls to collectors during optimization and add roots afterwards. [JavaScript](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/js/src/rtq/gc.ts) supplies its own runtime details.

This gives us three separate choices. The source determines which assumptions are true. A plan determines the order of optional improvements. The runtime and the destination determine which work is required for a valid program. Disabling optional transformations must still leave the required work in place. The next example makes that distinction visible in arithmetic alone.

## 9. A processor with a divide instruction still needs a translation

Mid and the RISC-V target both have signed integer division. They agree that −8 divided by 2 is −4. They disagree about what has to happen when the divisor is zero. They also disagree on a second case, for which the divisor is perfectly ordinary.

A signed 32-bit integer ranges from −2,147,483,648 to 2,147,483,647. Dividing the lower endpoint by −1 would give 2,147,483,648. That number is one larger than the largest positive result the representation can hold. This condition is **overflow**.

The [Wasm numeric rules for signed division](https://webassembly.github.io/spec/core/exec/numerics.html#op-idiv) give no numeric result in either case. The [execution rule for a binary instruction](https://webassembly.github.io/spec/core/exec/instructions.html#exec-binop) then requires a trap. Mid's `i32.div_s` follows those rules. The [RISC-V M extension, division operations, Table 1](https://docs.riscv.org/reference/isa/v20260120/unpriv/m-st-ext.html#divby0) defines a numeric quotient for both. Division by zero gives all ones. Signed overflow gives the dividend. If the compiler emitted the machine division alone, both exceptional paths would silently return an integer.

### Make the distinction explicit

**Legalization** is the compiler step that takes a valid input program and rewrites it into forms a particular later stage accepts. A legal form is specific to that stage and to its target configuration. **Instruction selection** chooses target instructions or sequences for those forms. Some back ends have a machine IR in which target instructions and constraints on registers can be represented and checked before the final code is written.

Here is the relevant input to the RV32 legalizer and its output. The technical term `trap_if` means “if the condition is true, stop execution with the indicated trap.” The first test recognizes a zero divisor. The second recognizes the one pair of signed operands whose quotient does not fit.

```text
fn divide(%0, %1) {
  entry:
    %2 = i32.div_s %0, %1
    ret %2
}
```

```text
fn divide(%0, %1) {
  entry:
    %3 = i32.eqz %1
    trap_if %3, "integer divide by zero"
    %4 = i32.const -2147483648
    %5 = i32.eq %0, %4
    %6 = i32.const -1
    %7 = i32.eq %1, %6
    %8 = i32.and %5, %7
    trap_if %8, "integer overflow"
    %9 = rv.div %0, %1
    ret %9
}
```

The [target pass that adds the tests](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/rv32/legal/fixups.ts) can now use `rv.div`, which has the target's nontrapping behavior, on the remaining path. I ran the two graphs using their respective interpreters. The second column below is derived from the instruction manual. It shows what we would get if we simply substituted the machine division.

| Inputs | Bare signed RISC-V division, by specification | Mid before translation, observed | RV32 graph after translation, observed |
|---|---|---|---|
| −8 and 2 | −4 | −4 | −4 |
| 1 and 0 | −1 | Integer divide by zero | Integer divide by zero |
| −2,147,483,648 and −1 | −2,147,483,648 | Integer overflow | Integer overflow |

The last two columns compare executable intermediate graphs. These three trials are separate from the emulator runs in Section 2. The distinction matters when diagnosing a failure. An interpreter comparison can locate a problem in legalization before instruction selection and machine execution enter the comparison.

### How a real back end combines definitions

During translation, the program may contain some operations still to be translated and others already expressed in target terms. The [RV32 definition](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/rv32/legal/ir.ts#L77-L96) first installs fragments, then takes specifications from the complete Mid definition with specific exclusions. This excerpt is the central loop, with the comment removed.

```ts
const R = tk.ir('wasm-rv32') as IR<any>;
R.use(...Mid.fragments);
R.use(computedGoto);
for (const op of Mid.ops()) {
  const { name } = op;
  if (name === 'call' || name === 'call_indirect' || name.startsWith('exn.') || name.startsWith('tail.')) continue;
  if (R.ops().has(name)) R.extend(name, { ...op.spec });
  else R.op(name, { ...op.spec } as any);
}
```

An instruction beginning with `exn.` belongs to the exception-handling family. Ordinary calls and tail calls need the target's calling rules. A **calling convention** specifies how arguments and results travel between a caller and a callee. On this processor a *word* holds 32 bits. A value that fits in one source operand may require two target words. The target supplies its own call behavior.

I enumerated both definitions and compared the names with [`LEGAL_OPS`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/rv32/legal/legalize.ts), the default set of operations accepted at the end of legalization. The counts describe the checked-in default. Choosing extra target features such as the Zbb bit-manipulation instructions can change the final set.

| Set | Number of names | How to read the count |
|---|---:|---|
| Standard Mid | 241 | Starting vocabulary |
| In both definitions | 234 | The seven Mid-only names concern exceptions |
| In RV32 alone | 34 | Added target and extension operations |
| RV32 during translation | 268 | 234 common plus 34 others |
| Permitted at the end by default | 109 | 79 common plus 30 others |
| Registered in RV32 but excluded at the end | 159 | 268 minus 109 |

Four of the common names had different evaluator or control functions in the two definitions. They were the direct and indirect forms of normal and tail calls. Equal evaluator objects for the rest do not prove identical behavior under different runtime environments. The final check also examines value types. The question “is the operation supported?” needs at least a **stage**, a **use** and a **target**.

### How much of splitting a word can a generic pass do?

A 64-bit integer has a low 32-bit word and a high 32-bit word. For example, `21,474,836,483 = 5 × 2³² + 3`. Passing the low word first gives the pair `(3, 5)`. Changing the representation of a function parameter changes every edge that carries it. The caller, the destination block and the return must all agree.

I tried the smallest possible function that exercises the issue. It takes a single `i64`, passes it to another block and returns it. Here are the actual source and target graphs.

```text
fn edge(%0) {
  entry:
    jump done(%0)
  done:
    %1 = arg
    ret %1
}
```

```text
fn edge(%0, %1) {
  entry:
    jump done(%0, %1)
  done:
    %2 = arg
    %3 = arg
    ret %2, %3
}
```

The opening comment of the [RV32 splitter](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/rv32/legal/split.ts#L1-L13) says that the generic lowerer can map one source parameter to just one target parameter. The [toolkit tests](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/test/circuits.test.ts) show a newer facility for several results. I tried `tk.lower(Mid, R, 'copy', {many: true}).params(() => 2)`. Expanding the function parameters worked. Asking the generic copier to transfer the jump unchanged failed.

```text
copy: argument 0 of jump (jump) stands for 2 values: 'jump' needs a case of its own
```

The new jump must carry two arguments. After adding explicit cases for the block parameter, jump and return, the generic translation produced the same printed graph as the production pass. It passed four input checks, including the pair `(3, 5)`. The catch was visible only in the *metadata*, information attached to the function beyond the instructions themselves. The generic result had an empty function description. The production translator retained the original Wasm signature, recorded a signature with two 32-bit inputs and two 32-bit results, and preserved the function number.

That result changes the rationale for keeping the splitter. The generic facility can handle expanding parameters. A production translation still needs rules for edges, multi-result calls, memory accesses, signatures and tracking where new values came from. Correct the obsolete comment. Keep the tested target implementation. Look for another real translation that needs the same edge expansion before moving a new helper into the toolkit.

### The same operation with a different use

A second target example makes the role of the consumer precise. A **predicate** computes a yes-or-no answer. The Mid predicate `i32.add_overflow` returns 1 when the mathematical sum is too large or too small to fit in a signed 32-bit integer, and 0 when it fits. A processor can sometimes test a piece of state set by an addition, called an overflow **flag**, and branch immediately. If a caller wants the answer as a number to store or return, the compiler must also make that value available.

I constructed two functions. One used the predicate only to select a branch. The other returned it. Here is the first.

```text
fn ifOverflow(%0, %1) {
  entry:
    %2 = i32.add_overflow %0, %1
    br %2, yes(), no()
  yes:
    %3 = i32.const 1
    ret %3
  no:
    %4 = i32.const 0
    ret %4
}
```

I ran the [native preparation code](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/compile.ts#L80-L106) with optional optimization disabled and bounds checks enabled. Both the legalization and bounds phases still ran. The table records how the compilers prepared the functions. Separately, I checked the results on five input pairs per function in the Mid interpreter, the Wasm engine and the RV32 emulator.

| Consumer | Used only as branch condition | Returned as a number |
|---|---|---|
| x86-64 preparation | Keeps the predicate for selection | Expands it |
| AArch64 preparation | Expands it | Expands it |
| Standard Mid text writer | Accepts the original | Accepts the original |

For x86-64 the [`onlyBranches` test](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/legalize.ts#L193-L202) checks every use, including whether a branch also passes the value as an argument to a destination. Here is how preparation expanded the second function.

```text
fn returnOverflow(%0, %1) {
  entry:
    %3 = i32.add %0, %1
    %4 = i32.xor %0, %3
    %5 = i32.xor %1, %3
    %6 = i32.and %4, %5
    %7 = i32.const 0
    %8 = i32.lt_s %6, %7
    ret %8
}
```

The addition keeps the low 32 bits, giving a *wrapped* result. For instance, 2,147,483,647 plus one produces the bits for −2,147,483,648. Both inputs were positive and the wrapped sum is negative. In general signed addition overflows exactly when both operands have signs different from the sign of the wrapped result. The exclusive-or operation `xor` sets a bit exactly where its two inputs differ. The two exclusive-ors compare each input to the sum. The `and` keeps a bit only when both comparisons set it. Testing whether the result is negative examines the top bit, which is the sign bit. This reasoning explains why the expansion works even for pairs that we never tried.

Here we have three distinct meanings of “supported.” A writer can store the operation. A preparation pass can translate it to other operations. A selector can exploit a particular use directly. A global yes-or-no table keyed by operation name would miss the distinction. An inspection tool should display what the existing preparation or check decided for the actual program.

## 10. What makes a small compiler large?

A client may need to understand only a few operations. How much of the shared package does it have to include? The policy compiler in Section 1 uses just six different Mid operation names. It does not need the standard optimization plan to build or emit its result. Does the plan still end up in a distribution of that compiler?

Here we measure the JavaScript **implementing the compiler itself**. A byte saved there reduces the size of the tool a user obtains. It says nothing about the length of an emitted policy or how long a task runs.

### Two ways to count a dependency

A JavaScript *module* is a unit of source code that can supply functions to other files. This is the organization of the compiler's own code, separate from the Mid modules it constructs. An *entry point* is the first module a tool asks to load. It can import functions from modules that themselves import other modules. A source loader follows those dependencies to form an executable program. It may visit a file containing many services the client will never call. A **bundler** combines the needed code into a distributable file. When it can prove parts are unnecessary it may omit them, a process often called *tree shaking*. **Minification** shortens the resulting code, for example by shortening internal names. **Compression** such as gzip is a separate operation on the resulting bytes.

I used Node.js to run JavaScript outside a browser, and esbuild to assemble distributable files. I measured the number of distinct Mid files loaded in a fresh Node process and the number of Mid files that contributed any bytes to a minified bundle. I counted the size of the complete bundle because a client distributes the complete program. By comparing the list of contributing files as well, we can check why that size changed.

The [package entry](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/index.ts) offers a wide range of functionality. The [program builder file](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/program.ts) contains two relevant lines, separated by the builder implementation.

```ts
import { optimization } from './opt/pipeline.ts';

// The program builder and helpers are defined here.

export const mid = { ...optimization, program: (options?: ProgramOptions) => new ProgramBuilder(options) };
```

The three dots copy properties from the optimization object into a new object. The object also offers `program`. It is a convenient interface for authors using both facilities. But even the file **defining** the builder imports and combines the optimizer. Restricting the outer list of exports can leave that inner dependency intact.

```mermaid
flowchart TD
    A["Policy compiler"] --> M["mid.program"]
    M --> O["Convenience object in program.ts"]
    O --> B["ProgramBuilder"]
    O --> P["Optimization plan"]
    B --> D["Mid definition"]
    P --> T["Optimization passes"]
    style B fill:#e1f5ea,stroke:#207055,color:#103a2d
    style P fill:#ffede0,stroke:#ab592a,color:#56220f
    style T fill:#ffede0,stroke:#ab592a,color:#56220f
```

### An experiment that changes one dependency at a time

I ran three versions of the same small entries. **Root** uses the checked-in package. **Focused** substitutes a list that re-exports only the names these particular clients need. **Detached** keeps the focused list and also removes the optimizer import in the builder file in memory. The last substitution is valid only in a closed trial in which no caller tries to obtain optimization through that object. An explicit optimizer control imported and ran the real optimizer separately.

For each workload I checked answers in the source process, in the resulting bundle and across the applicable alternatives. The workload boundaries matter.

- The scheduler parses the policy, builds it, evaluates three weights and emits C. Equality includes the emitted C text.
- The JVM path starts with a class prepared outside the measured entry. It imports the method for doubling, runs it in Mid, writes a class, reads it back and runs the imported method. Equality includes the emitted class bytes.
- The Wasm path decodes, checks and re-encodes a module returning 42. It also checks a truncated input and an inconsistent return type.
- The builder control constructs a doubling function. The optimization control additionally runs the standard plan. Both must return 42 for 21.

The study used Node 26.8.1 and esbuild 0.28.2 with the source condition `ctk-source`, browser platform, ES module output, ES2022 target, bundling, tree shaking and minification. The bundles were executed in Node. The last column is gzip at level 9. These are isolated entries for real components. They exclude the command-line interface, the interactive workbench and the rest of a deployed application.

| Entry | Trial | Mid files loaded | Mid files retained | Minified bytes | Gzip bytes |
|---|---|---:|---:|---:|---:|
| Wasm reader and writer | root | 45 | 4 | 56,320 | 16,879 |
| Wasm reader and writer | focused | 5 | 4 | 56,320 | 16,879 |
| Scheduling policy | root | 45 | 27 | 308,393 | 96,092 |
| Scheduling policy | focused | 28 | 27 | 308,393 | 96,071 |
| Scheduling policy | detached | 11 | 10 | 252,469 | 76,523 |
| JVM round trip | root | 45 | 28 | 199,098 | 66,033 |
| JVM round trip | focused | 29 | 28 | 199,098 | 66,032 |
| JVM round trip | detached | 13 | 12 | 144,103 | 46,818 |
| Builder class | root | 45 | 26 | 178,274 | 59,132 |
| Builder class | focused | 27 | 26 | 178,274 | 59,147 |
| Builder class | detached | 10 | 8 | 122,355 | 39,507 |
| Explicit optimizer | root | 45 | 26 | 178,293 | 59,145 |
| Explicit optimizer | detached | 27 | 26 | 178,299 | 59,138 |

Narrowing the Wasm entry brought source loading down from 45 Mid files to five. Both bundles included code from four Mid files and were exactly 56,320 bytes. The same pattern appeared for the package's existing `/profile` reader, which went from 45 files loaded to one while both bundles measured 900 bytes. A direct import for the storage-slot allocator left both bundles at 393 bytes. A direct import of the definition left both at 119,183 bytes. Fewer files loaded is a real change. Its effect on elapsed startup time is unmeasured.

For the policy and JVM clients, the focused entries saved **zero minified bytes**. The chart compares the plain JavaScript sizes on one scale. The entry that explicitly asks for optimization still needs the same passes. Its six-byte difference is too small to see at this scale.

![The policy bundle shrinks from 308,393 to 252,469 bytes and the JVM bundle from 199,098 to 144,103 when the builder stops importing the optimizer. The control grows by six bytes.](_assets/ctk-mid-003-bundles.png)

For the two clients that can dispense with optimization, we can express the saving as a fraction of their starting size. For example, the policy entry lost `55,924 ÷ 308,393`, about 18.1%. Compression reduces the absolute difference in bytes.

| Entry | Difference from root to detached | Fraction of root size saved | Fewer gzip bytes |
|---|---:|---:|---:|
| Scheduling policy | 55,924 bytes smaller | 18.1% | 19,569 |
| JVM round trip | 54,995 bytes smaller | 27.6% | 19,215 |
| Explicit optimizer | 6 bytes larger | No saving | 7 |

The two sets of retained files explain why the savings were so similar. In the [full import and bundle records](_assets/ctk-mid-003-loads.tsv), subtract the detached entry's `bundle_paths` from the corresponding root entry's. **Sixteen files disappeared from both bundles.** Fourteen were under `opt/`, including the plan itself. The others were `goto.ts` and `values.ts`. The policy compiler also lost `ssa.ts`. The JVM importer still needs it for the local variables discussed in Section 3. The optimizing control lost none of its contributing Mid files.

An application that imports an optimization plan elsewhere can retain those same files. This is why the next measurement should use an actual distribution. Neither a reduction in startup time nor a change in the speed of the generated program follows from this experiment.

## 11. Which changes are worth making?

The examples give three independent reasons to separate parts of the compiler. A component may know facts that will disappear after translation, as in the image schedule. A transformation may have to change an entire program consistently, as with function numbers. A service may be useful to some consumers but unnecessarily included by others, as with the optimizer. Each calls for a different kind of change.

### Four designs compared

For this decision I assume the current trusted compiler workspaces, programs constructed by their builders or validated importers, and private extensions that preserve the meaning of existing operations. A consumer still has to specify which inputs it supports. The measured sizes apply to the particular package versions and entry points above. There is no proposed change to the external binary formats or the behavior of arbitrary third-party programs.

| Design | What it would improve | What the experiments say about its cost |
|---|---|---|
| Keep the implementation and improve its documentation | Clarifies the lifetime of names, what a clone carries and when a private operation must be replaced | Cheapest useful change. Leaves the measured builder dependency in place |
| Give each client its own selectable subset of standard Mid | Lets a small client request fewer operation definitions | The shared intersection is two names. Each combination would have to accommodate the operations its passes generate and the behavior its targets require |
| Move the domain and target IRs into one shared language | Reduces the number of named representations | Either the shared passes confront row schedules, call conventions and parallel execution rules, or the compiler discards their information too early |
| Keep the standard definition and separate construction from optional services | Preserves one set of executable meanings and lets small consumers avoid the optimizer | Requires one additional entry and verification of real client builds. The in-memory experiment identifies two likely users |

I would begin with documentation and tests, then try the last design. A wholesale replacement would require a new description of every live contract before we could tell if the replacement worked. We have direct evidence for improving a much smaller dependency. The same evidence argues for leaving some fairly complicated code, especially target-specific translators, where it is.

### A possible change to the package

The existing [package manifest](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/package.json) already has separate entries for the main interface and the profile reader. I would try a construction entry called `@go-go-golems/ctk-mid/build`. **This path did not exist in the measured snapshot.** It would expose the existing builder directly. The ordinary entry would keep the convenience object with its existing optimization methods.

```mermaid
flowchart TD
    L["Proposed build entry"] --> B["Existing ProgramBuilder"]
    R["Existing root entry"] --> O["Convenience object"]
    O --> B
    O --> P["Existing optimization plan"]
    B --> D["One standard Mid definition"]
    P --> D
    style L fill:#e1f5ea,stroke:#207055,color:#103a2d
    style D fill:#e0eeff,stroke:#3565a7,color:#132d50
```

The implementation would leave `ProgramBuilder` and its helpers in `program.ts`, move the composition of `mid` to the root-facing module and re-export the necessary construction utilities directly from their owning files. The first two clients need a subset of `ProgramBuilder`, `verifyMid`, `MidControl`, `SsaBuilder` and the corresponding types. Publishing another entry that merely re-exports the full root would risk keeping the dependency we wanted to remove.

Using an internal file path directly is enough for a measurement. It makes real applications depend on the internal file layout. Creating a separate package would require new workspace dependencies and build rules. The extra entry within the existing workspace is the smallest interface worth trying for several clients. It should create neither a second builder implementation nor a second standard definition object.

I would test the proposed change in this order.

1. **Check identity and behavior.** A builder obtained from either path must produce a program with the same standard `p.ir.ir` object. Explicitly supplied private definitions must still work. Repeat the high-weight policy test, the class round trip and the checks of references after program edits.
2. **Measure the real applications.** Use the actual exported path in both the policy compiler and the JVM importer. Compare source resolution, TypeScript consumers and distributed bundles. Keep the optimizer control. Compare the retained paths in addition to total bytes.
3. **Stop if the gain disappears.** If the deployed entries already include the optimizer from another dependency and there is no relevant improvement for the intended clients, keep the clearer internal dependency direction and the documentation. Avoid making a second public spelling a permanent obligation without a user for it.

The detached trial retained a reduced `mid.program` convenience object for the two application measurements. A separate builder-only control tested the class. We have yet to measure the real applications using the proposed entry. C and JavaScript clients that already request the optimizer should keep using the complete interface.

### What a new import path will not change

The repository chooses tests through a planner called [**Gate**](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/tools/gate/docs/cli.md). I asked it to plan a checkpoint with one existing source path at a time marked as changed. One demand is a required combination of a test family, variant and architecture. A demand can contain several test items. The table reports the plan, without running those suites.

| Simulated change | Required demands |
|---|---:|
| Toolkit definition | 126 |
| Mid definition | 101 |
| Mid storage-slot allocator | 101 |
| Mid specializer | 101 |
| Mid continuation transform | 101 |
| x86-64 selector | 89 |
| C entry point | 25 |
| Continuations package lowerer | 17 |
| JVM class emitter | 6 |
| Scheduler policy | 2 |

The four Mid paths produced identical lists after sorting the entries by family, variant, architecture and test count. Each list covered 76 distinct test families. This is a measure of the current test policy. A subpath in the same workspace does not change who owns those tests. Nor is the number of demands a measurement of execution time. Moving a service to another package for faster testing would need its own comparison on a real change.

### Who should own the next change?

A new feature often contains more than one decision. The computed-jump example needed a private operation, rules for optimizers that copy code and a target-specific choice of representation. Putting all three in a new universal operation would force consumers that never see these addresses to participate in the design.

| If the next request is… | Start here | Example that justifies the choice |
|---|---|---|
| A new way to inspect an existing product | Add a stage or a passive description | The image plan can be inspected separately from the generated loops |
| A local concept needed temporarily | Use a private fragment and replace the operation before its first incompatible consumer | `study.twice` disappears before ordinary text exchange |
| A behavior several clients need to represent | Keep a shared operation if the behavior must remain visible to later passes | An overflow predicate lets selection inspect its uses |
| A reusable procedure on existing programs | Supply a pass or service with explicit inputs | Keeping live references visible to a collector |
| A choice requiring a distinct set of invariants for several steps | Keep a dedicated IR and a translation that verifies the boundary | RV32 word splitting and final operation checks |
| A purely structural operation with independent users | Check the toolkit's existing facilities before adding anything | The generic lowerer already supports several output values |

Authors of inspection tools also gain from this division. An editor can show the operations registered in a definition with `ops().describe()` and the positions in a plan with `steps().describe()`. To show what happened to this particular function, it needs the operations present in the body, observations of the passes that ran and the actual target's preparation result. A second implementation of the target's rules would have to reproduce even the multiple uses of one overflow test.

A smaller example concerns storage. Values needed at the same time must occupy different locations. [`assignSlots`](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/slots.ts) already solves that problem for preserving references during garbage collection and for [the storage a compiled Common Lisp function needs while it runs](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/apps/common-lisp/src/world/native-frame.ts). A new toolkit export becomes attractive when a user needs the allocator without the rest of Mid.

The [specializer](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/spec/specialize.ts) and its [checker](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/spec/check.ts) belong together. The [continuation pass](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/continue.ts), which extracts work that can be resumed later, relies on internal copying and SSA repair. Moving one file to its only direct user could introduce a dependency in both directions. I would document those services first.

The decision would change if independent producers required incompatible meanings for an existing shared operation, or if a private extension repeatedly forced unrelated transformations to understand it. Record the smallest example, the first stage that cannot preserve it and the observable error. Compare an early translation with maintaining the extra representation until that stage. A concrete example like the unsigned comparison is a stronger basis for a redesign than a count of directories.

## 12. A small laboratory for the reader

These experiments use the [repository at the measured revision](https://github.com/go-go-golems/compiler-toolkit/tree/c7b9f69503350dcb5c44b7f4bc3592ca4100075b). The earlier tables refer to the exact source and versions used for this study. For a fresh checkout, use the following commands in a new directory. I used Node 26.8.1 and the project's lockfile. You do not need a RISC-V processor, a Java installation or a GPU to run these examples.

```sh
git clone https://github.com/go-go-golems/compiler-toolkit.git
cd compiler-toolkit
git switch --detach c7b9f69503350dcb5c44b7f4bc3592ca4100075b
npm ci
```

Run the following blocks **separately** from that checkout's root. The `ctk-source` condition tells the project's packages to use their source entries. The shell passes the text between the two `JS` markers to Node as a module. The first experiment changes a copy of a program. The third changes source text as the bundler reads it. Neither edits a compiler file.

### Experiment 1. Can a well-formed program give a wrong answer?

Predict the last two lines before running this. The comparison changes only in the clone. In JavaScript `x >>> 0` computes the unsigned reading of the low 32 bits, so the leftmost column shows the policy weight. The other two columns show the original and altered answers in nanoseconds.

```sh
node --conditions=ctk-source --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import { compilePolicy } from './apps/scx/src/policy.ts'
import { tk } from '@go-go-golems/compiler-toolkit'
import { verifyMid } from '@go-go-golems/ctk-mid'

const source = readFileSync('apps/scx/examples/weighted.js', 'utf8')
const p = compilePolicy(source)
const wrong = p.ir.clone()
for (const v of wrong.fns[0].values('i32.lt_u'))
  v.replaceWith(b => b['i32.lt_s'](v.arg(0), v.arg(1)))

wrong.apply(tk.std.verifySSA)
wrong.apply(verifyMid)
for (const x of [0, 99, 100, 101, 2147483647, -2147483648, -1]) {
  console.log(x >>> 0, p.ir.run('sliceNs', [x])[0], wrong.run('sliceNs', [x])[0])
}
JS
```

The two verifiers return normally. The first differing row should read `2147483648 4000000 1000000`. If you test only ordinary values around 100, the fault is invisible. This test deliberately supplies a **wrong translation** as a control. It is separate from the production compiler.

### Experiment 2. What does each destination actually promise?

The next command builds the original program once. The emulator accepts machine words represented as JavaScript integers of arbitrary precision, called `BigInt` values. We pass the unsigned bits to it explicitly. All of the policy results fit in the ordinary JavaScript numbers used to print the answers.

```sh
node --conditions=ctk-source --input-type=module <<'JS'
import { readFileSync } from 'node:fs'
import { compilePolicy } from './apps/scx/src/policy.ts'
import { wasmBinary } from '@go-go-golems/ctk-backend/wasm'
import { compileRv32Mid, EmuRuntime } from '@go-go-golems/ctk-backend/rv32'
import { compileJvmMid } from '@go-go-golems/ctk-jvm'

const p = compilePolicy(readFileSync('apps/scx/examples/weighted.js', 'utf8'))
const wasm = new WebAssembly.Instance(new WebAssembly.Module(wasmBinary(p)))
const { image } = compileRv32Mid(p.module, p.ir.clone(), {
  opt: false, verify: true, features: p.features
})
const rv = new EmuRuntime({ checks: true })
const entry = rv.instantiate(image, () => undefined).exports.get('sliceNs').value
for (const x of [0, 99, 100, 101, -1]) {
  const a = p.ir.run('sliceNs', [x])[0]
  const b = wasm.exports.sliceNs(x)
  const c = Number(rv.call(entry, [BigInt(x >>> 0)])[0])
  console.log(x >>> 0, a, b, c)
}
try {
  compileJvmMid(p, 'Policy')
} catch (e) {
  console.log(e.message)
}
JS
```

The three result columns should agree on all five rows. The last row should be `4294967295 4000000 4000000 4000000`. The final diagnostic about `i32.lt_u` comes from the class writer. We can now tell the difference between the observed refusal and the wrong answer that silently accepting a signed substitute would have produced.

### Experiment 3. Where did the bytes go?

Here is a compact version of the policy bundle experiment. The bundler's `onLoad` hooks can supply different contents when it asks for a file. In the focused trial, the index offers only the two exports needed here. In the detached trial we also replace the optimizer import in this particular historical version. This experiment is intentionally specific to the checked-out source. Do not use this substitution on an application that expects the plan to be available.

This reduced experiment checks the three bundled answers against one another, including the emitted C. The full study also used independent source processes to count loaded paths and compare unbundled results. The reduced experiment reproduces the byte columns of the three policy rows.

```sh
node --conditions=ctk-source --input-type=module <<'JS'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { deepStrictEqual } from 'node:assert'
import { gzipSync } from 'node:zlib'

const dir = resolve('packages/mid/src')
const contents = "export {compilePolicy} from './apps/scx/src/policy.ts';" +
                 "export {emitSlice} from './apps/scx/src/emit.ts'"
const policy = readFileSync('apps/scx/examples/weighted.js', 'utf8')
let baseline
for (const mode of ['root', 'focused', 'detached']) {
  const trial = { name: 'trial', setup(b) {
    if (mode === 'root') return
    b.onLoad({ filter: /\/packages\/mid\/src\/index\.ts$/ }, () => ({
      contents: "export {mid} from './program.ts'; export {verifyMid} from './verify.ts'",
      loader: 'js', resolveDir: dir
    }))
    if (mode !== 'detached') return
    b.onLoad({ filter: /\/packages\/mid\/src\/program\.ts$/ }, file => ({
      contents: readFileSync(file.path, 'utf8').replace(
        "import { optimization } from './opt/pipeline.ts';",
        "const optimization = {}"),
      loader: 'ts', resolveDir: dir
    }))
  }}
  const result = await build({
    stdin: { contents, resolveDir: resolve('.') },
    platform: 'browser', format: 'esm', target: 'es2022',
    conditions: ['ctk-source'], bundle: true, treeShaking: true,
    minify: true, write: false, plugins: [trial]
  })
  const js = Buffer.from(result.outputFiles[0].contents)
  const api = await import('data:text/javascript;base64,' + js.toString('base64'))
  const p = api.compilePolicy(policy)
  const answer = [[99, 100, 101].map(x => p.ir.run('sliceNs', [x])), api.emitSlice(p)]
  baseline ??= answer
  deepStrictEqual(answer, baseline)
  console.log(mode, js.length, gzipSync(js, { level: 9 }).length)
}
JS
```

On the specified toolchain my output was as follows. The columns are trial, minified bytes and compressed bytes. Notice that equal lengths of minified text need not result in equal compressed lengths.

```text
root      308393  96092
focused   308393  96071
detached  252469  76523
```

For a quick independent check that needs no compiler checkout, open the two tab-separated tables alongside this article. The [operation matrix](_assets/ctk-mid-003-operations.tsv) contains one count per name per program. The [bundle records](_assets/ctk-mid-003-loads.tsv) contain all twenty trials and their file lists. The column `node_paths` gives files loaded from `packages/mid/src`. The column `bundle_paths` lists files from that directory that contributed positive bytes according to esbuild's output metadata.

### Where to read the implementation

This study is recorded as CTK-MID-003 in Compiler Toolkit's project records. Each link below points to a specific revision so that the examples can be compared with the code that produced them.

| Question | Starting points in the pinned source |
|---|---|
| How is a definition assembled and made executable? | [Definition and fragment API](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/ir.ts), [Mid construction](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/ir.ts), [runtime requirements](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/runtime.ts) |
| How do I build, check and move a program? | [ProgramBuilder](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/program.ts), [Mid verification](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/verify.ts), [lowering](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/toolkit/src/lower.ts), [text transfer](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/serial.ts) |
| Which facts must a transformation preserve? | [Value and memory assumptions](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/facts.ts), [function references](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/functions.ts), [live references at calls](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/gcroots.ts) |
| Which transformations are optional? | [Standard plan and baseline](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/opt/pipeline.ts), [optimizer tests](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/test/opt.test.ts), [native preparation](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/compile.ts) |
| What can a target actually consume? | [JVM writer](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/jvm/src/index.ts), [RV32 operation set](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/rv32/legal/ir.ts), [final restrictions](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/backend/src/rv32/legal/legalize.ts) |
| How are dependencies and tests selected? | [Mid package entries](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/package.json), [root exports](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/packages/mid/src/index.ts), [Gate planner](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/tools/gate/docs/cli.md) |

For a comparison of block parameters in another compiler infrastructure, see the [MLIR Language Reference, Blocks](https://mlir.llvm.org/docs/LangRef/#blocks). For the exceptional arithmetic cases compare the WebAssembly specification's [integer division](https://webassembly.github.io/spec/core/exec/numerics.html#op-idiv) and [execution of binary instructions](https://webassembly.github.io/spec/core/exec/instructions.html#exec-binop) with [RISC-V multiplication and division, Table 1](https://docs.riscv.org/reference/isa/v20260120/unpriv/m-st-ext.html#divby0). The [project license](https://github.com/go-go-golems/compiler-toolkit/blob/c7b9f69503350dcb5c44b7f4bc3592ca4100075b/LICENSE) applies to its source.

Other reports in this vault cover the [earlier dependency census](../12/ARTICLE%20-%20How%20much%20of%20Compiler%20Toolkit%20depends%20on%20Mid.md), [constructing Mid programs](../../../../Projects/2026/12/13/PROJECT%20REPORT%20-%20CTK-MID-001%20-%20Building%20and%20executing%20Mid%20programs%20across%20compiler%20frontends.md), [building SSA as blocks become complete](../../../../Projects/2026/12/13/PROJECT%20REPORT%20-%20CTK-STD-001%20-%20Sealed%20block%20construction%20and%20liveness%20for%20JavaScript%20and%20Mid.md) and [translating JVM bytecode](../../../../Projects/2026/12/13/PROJECT%20REPORT%20-%20CTK-JVM-001%20-%20Translating%20between%20JVM%20bytecode%20and%20Mid.md). To follow one extension further, read about [removing private instructions before shared use](../../../../Projects/2026/12/12/PROJECT%20REPORT%20-%20CTK-047%20-%20Closing%20a%20private%20Mid%20definition%20before%20shared%20consumption.md) and [generating interpreters with computed jumps](../../../../Projects/2026/12/23/PROJECT%20REPORT%20-%20CTK-GOTO-001%20-%20From%20operation%20meanings%20to%20threaded%20interpreters%20in%20compiler-toolkit.md). The [comparative study of Datalog and Prolog](../../../../Projects/2026/12/24/PROJECT%20REPORT%20-%20CTK-LOGIC-002%20Phase%201%20-%20What%20two%20opposite%20languages%20share%20in%20one%20compiler%20and%20what%20its%20checks%20could%20see.md) examines how two source languages with very different execution rules share lower-level operations.

## What the next compiler author should ask

Return to the policy with the largest allowed weight. The scheduler front end knows what the input means. Mid records the decision to compare two unsigned integers. A checker can establish that both operands exist and have the right width. An interpreter can tell us what the chosen operation does. The target still has to preserve its meaning, and the policy author still needs an independent way to say that this task should receive four milliseconds.

That sequence gives a practical test for a shared compiler design. **Name the decision, identify who has enough information to make it, and write down an input for which a wrong choice becomes observable.** If several compilers can give the same answer for the same reason, share that work. Where the reasons diverge, preserve the information until the right component can decide. That is how the same compiler library can support more languages without requiring every client to understand all of them.
