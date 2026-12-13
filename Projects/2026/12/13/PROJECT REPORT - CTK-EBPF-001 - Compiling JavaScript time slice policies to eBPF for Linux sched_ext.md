---
title: "Compiling JavaScript time slice policies to eBPF for Linux sched_ext"
aliases: ["CTK-EBPF-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-EBPF-001]
tags: [project, compiler-toolkit, ebpf, sched-ext, javascript, mid, linux]
status: complete
---

# Compiling JavaScript time slice policies to eBPF for Linux sched_ext

A Linux scheduling callback can use a decision written in JavaScript without running a JavaScript engine in the kernel. The important compiler question is which source operations have an exact, independently checkable representation in the target program. This project takes one concrete decision from source to kernel execution. For each task presented to the enqueue callback, its scheduling weight determines a requested time slice. The callback then appends the task to the global dispatch queue.

The implementation is in `apps/scx` in compiler-toolkit. The first experiment ran a generated scheduler on an Ubuntu 6.17.0-42-generic kernel inside a disposable virtual machine. The kernel accepted the program and registered the scheduler under the name `ctk_slice`. One guest process entered the scheduling class at three different priorities. Each priority produced the expected decision.

| Linux nice value | Weight observed in enqueue | Requested slice, ns | Requested slice, ms |
|---:|---:|---:|---:|
| 0 | 100 | 2,000,000 | 2 |
| 5 | 33 | 1,000,000 | 1 |
| −5 | 305 | 4,000,000 | 4 |

These observations establish a specific connection between a source-level comparison, a field read in kernel code and the value passed to a queue operation. A task can block or yield before consuming a slice. The table therefore cannot establish the amount of execution time the task received. Measuring fairness would require multiple competing tasks and a separate measurement protocol.

## 1. Define the decision before designing the backend

A scheduler can make decisions about which processor to use, where to enqueue runnable tasks, how to order them and how to account for execution. A useful first program makes one of those decisions observable while fixing the others. Here, the kernel presents a task and enqueue flags. The callback reads the weight associated with the task, computes a slice in nanoseconds, and passes that slice and the original flags to the global queue operation. The queue policy stays constant during the experiment.

The complete policy in `apps/scx/examples/weighted.js` is short enough to analyze by inspection.

```js
function sliceNs(weight) {
  const normal = 100;
  if (weight < normal) return 1_000_000;
  return weight === normal ? 2_000_000 : 4_000_000;
}
```

The source function is pure. Its only input is a number and it has no access to a task pointer, a clock, a mutable map or the host. The numeric domain is the full unsigned 32-bit range of the kernel field. Three intervals partition that domain. The first consists of 0 through 99, the second contains 100 alone, and the third contains 101 through 4,294,967,295. All three results are exactly representable as JavaScript numbers.

A useful distinction follows. The program has a JavaScript source language, a scalar intermediate representation and a Linux calling convention. Those three layers have different type obligations. The frontend must preserve JavaScript comparison and return semantics on the supported inputs. Mid must preserve all bits of the incoming value and apply the intended comparison. The callback must perform a kernel field access using the declared task type and pass the task pointer to the kernel operation in its original form.

```mermaid
flowchart TD
  A[JavaScript function] --> B[Acorn syntax tree]
  B --> C[Name resolution and range checks]
  C --> D[Mid SSA function]
  D --> E[Mid interpreter]
  D --> F[Unsigned scalar C]
  F --> G[Host differential test]
  F --> H[Linux enqueue callback]
  K[Guest kernel BTF] --> H
  H --> I[Clang BPF ELF]
  I --> J[libbpf and guest kernel]
```

The full JavaScript compiler in this repository handles ordinary dynamic calls, boxed values, exceptions, speculative optimizations and garbage collection. None of those mechanisms is needed by the function above. Sending it through a general engine would require proving that all of the unnecessary runtime operations had been eliminated. The restricted frontend makes the supported domain explicit at the source.

## 2. A small source language with a proof obligation

The compiler parses one ordinary function declaration using Acorn. It expects the name `sliceNs` and one identifier parameter. A function may first bind numerical constants, then use a sequence of guarded returns and finally supply a default return. Conditional expressions support another decision inside any numeric expression. Comparisons are limited to unsigned numerical order and strict equality or inequality.

The implementation associates each numeric expression with a triple. The first component is a Mid value. The second and third are the lower and upper limits of its possible values. The frontend establishes these limits while emitting the function. It needs only three transfer rules.

| Expression | Lower limit | Upper limit |
|---|---:|---:|
| Weight parameter | 0 | 4,294,967,295 |
| Integer literal `k` | `k` | `k` |
| Conditional `p ? a : b` | `min(lo(a), lo(b))` | `max(hi(a), hi(b))` |

An identifier uses its earlier binding. The final rule computes an interval containing both alternatives. It can include points that the expression never produces. For example, the final return in the example can produce 2,000,000 or 4,000,000. The interval also includes 3,000,000. This loss of precision is acceptable because the property being checked is membership in a contiguous interval.

Every return must fall between 1 and 20,000,000 nanoseconds. The upper limit is the default refill quantum reported by the selected kernel's `SCX_SLICE_DFL`. This is a restriction chosen for the application. It gives a positive, explicitly bounded decision for every supported input. It does not imply that Linux requires this maximum for every scheduler.

The analysis is deliberately independent of branch conditions. Consider the following candidate.

```js
function sliceNs(w) {
  if (w === 0) return 1;
  if (w > 100) return 100;
  return w;
}
```

The last return is mathematically in the interval 1 through 100. The current checker sees the original parameter interval and rejects it. A more precise implementation would intersect the incoming interval with the facts established on each path that reaches the last return. There is no such analysis in this ticket. Recording this example distinguishes a source limitation from a target limitation.

The compiler also rejects calls. This restriction is essential to the translation of conditional expressions. Both alternatives will have been computed before a Mid selection chooses one. A function call in an unchosen arm could have an observable effect. Restricting operands to total, effect-free operations makes this translation valid.

## 3. Build one Mid function

The builder described in [[CTK-MID-001 report]] provides the declaration and execution interface. The application declares one parameter and one result of type `i32`, exports the function by name and defines it with the existing builder.

```ts
const program = mid.program();
const index = program.declare('sliceNs', ['i32'], ['i32']);
program.exportFunction('sliceNs', index);
```

The declaration establishes the width of each value. Signedness is a property of the operation that interprets the bits. A direct example is the weight 2,147,483,648. Its 32-bit pattern is `0x80000000`. The interpreter input uses the corresponding signed JavaScript bitwise result, −2,147,483,648. An unsigned less-than operation compares this pattern as 2,147,483,648. A signed less-than operation would incorrectly place it below 100.

The compiler selects `i32.lt_u`, `i32.le_u`, `i32.gt_u` and `i32.ge_u` for ordering. For equality, both interpretations agree on whether the two bit patterns are identical. The emitted C function also has unsigned inputs and unsigned constant operands. These choices have to agree across all consumers of the intermediate representation.

The following listing gives readable names to the actual value numbers in the serialized Mid output for the weighted example. The serialized representation stores the function parameter at index zero. Each subsequent definition is numbered in order.

```text
%0  parameter weight
%1  i32.const 100
%2  i32.lt_u %0, %1
%3  i32.const 1000000
%4  i32.eq %0, %1
%5  i32.const 2000000
%6  i32.const 4000000
%7  select %5, %6, %4
%8  select %3, %7, %2
    ret %8
```

Mid's select takes its true operand first, its false operand second and its condition last. For weight 33, the equality test is false. The inner selection produces 4,000,000. The outer selection sees that 33 is smaller than 100 and chooses 1,000,000. Computing the unused 4,000,000 has no observable effect. The corresponding source function would return early.

For a sequence of guards, the frontend starts with the final return and traverses the guards in reverse order. Each step creates a new selection whose true operand is the guarded result and whose false operand is the previously accumulated result. An induction on the number of remaining guards proves that the earliest successful guard wins. The regression suite uses overlapping guards to distinguish that rule from last-match semantics.

The toolkit runs `tk.std.verifySSA` and Mid runs `verifyMid`. Together they check value use and the intermediate representation's type requirements. The semantic obligation that a source comparison is unsigned still belongs to the frontend. A well-typed signed comparison would satisfy ordinary structural checks.

## 4. Produce an ELF object with a kernel callback

The emitter in `apps/scx/src/emit.ts` reads the single entry block. It assigns each SSA result a generated C name and emits one definition using its previously named operands. Source identifiers never become C text. A JS parameter named `$local` therefore has exactly the same target spelling as a parameter named `weight`. Tests exercise that separation.

The fixed callback supplies an instance of the scheduler ABI. Its two arguments are a kernel task pointer and the enqueue flags. The relevant statements are these.

```c
u32 weight = p->scx.weight;
u32 slice = slice_ns(weight);
last_decision = ((u64)weight << 32) | slice;
scx_bpf_dsq_insert(p, SCX_DSQ_GLOBAL, slice, enq_flags);
```

The upper half of the diagnostic word records the input. The lower half records the output. The diagnostic word is an observation of the arguments at a particular point in the callback. It is shared and records no task identity. The experiment can use this word because the guest uses one CPU and one opted-in test process. Concurrent attribution requires a different measurement design.

The callback also illustrates a boundary in Mid's current pointer model. The `ptr` type used by the existing frontends represents a 32-bit address in linear memory. A kernel task pointer has a kernel-defined type and is valid for specified operations during the callback. Translating it through the current Mid pointer type would lose information. Keeping the field access and queue operation in a fixed kernel binding allows the application to share the scalar compiler immediately.

Clang receives BPF C, the generated kernel type header and libbpf's definitions. It emits a little-endian BPF relocatable object. The initial probe consisted of a signed integer predicate and produced six instruction slots. That observation established that this installation of Clang had the BPF target. The actual scheduling function generated 168 bytes of program text, equivalent to 21 eight-byte slots. Some BPF operations occupy two slots. The slot count is therefore a measure of program text size, independent of the much larger amount of type and debugging metadata.

| Object evidence | Interpretation |
|---|---|
| `struct_ops/ctk_enqueue` | The program to be associated with the callback |
| `.struct_ops.link` | The scheduler definition that references the program |
| `.BTF` and `.BTF.ext` | Type metadata and relocation information |
| CO-RE relocation at `0x10` | The load of `task_struct.scx.weight` |
| Data relocation at `0x70` | The diagnostic decision word |
| Kfunc relocation at `0x98` | The insertion operation supplied by the kernel |

The actual field load is at byte offset 16 of the instruction stream. The offset of the field within a task is a different quantity. It appears as an operand of the load and is described by the field relocation. This distinction matters when reading a disassembly against type data from another kernel. The [Linux sched_ext documentation](https://docs.kernel.org/scheduler/sched-ext.html) describes the interface and its stability limits. The source version for this experiment is [Linux 6.17](https://github.com/torvalds/linux/blob/v6.17/kernel/sched/ext.c).

## 5. Establish the target contract in a guest

The development host ran kernel 6.8.0-155-generic. It had BTF for its own kernel and no sched_ext interface. A header generated from that host could not describe the target scheduler. I downloaded Ubuntu's 6.17.0-42-generic kernel package, verified its checksum and extracted its compressed boot image and uncompressed ELF. The ticket fetch script checks the package and image digests. The guest test derives `vmlinux.h` from the ELF and boots the matching image.

The raw BTF identified a void insertion function with four parameters. The types also supplied the global queue identifier and partial-switching flag. The compiler uses their symbolic names. An earlier or later kernel must be checked independently because an available symbol name alone does not establish an identical callback contract.

The test boots QEMU with software emulation, one processor, an in-memory root filesystem and no network interface. The initramfs contains the generated object and a small static program linked with libbpf. The program runs as PID 1 and checks for the guest boot marker. It opens the object, requests a kernel load, attaches the operations map and reads the active scheduler name from sysfs. Registration must report `ctk_slice`.

The scheduler requests partial switching. The test process explicitly opts in, sleeps and wakes. The wakeup presents the runnable task to the scheduler. The test reads the decision word and verifies the requested duration. It opts out, changes its nice value and repeats. It then destroys the link, closes the object and powers down.

```text
SCX_LOADED
SCX_ATTACHED ctk_slice
nice=0 weight=100 slice_ns=2000000
nice=5 weight=33 slice_ns=1000000
nice=-5 weight=305 slice_ns=4000000
SCX_PASS detached
```

There are three distinct observations here. Successful loading establishes kernel acceptance of the object. Reading the registered name establishes that the scheduler became active. The three different observations establish that the callback executed with changing inputs. An unchanged initial value in the diagnostic word could not satisfy all three checks.

## 6. Interpret the test evidence

The source suite compares two trusted policies against JavaScript execution, Mid interpretation and a host build of the emitted scalar C. Nine inputs cover zero, one, the values around 100, three values around the high bit and the largest unsigned integer. The source evaluation in this differential test is confined to repository fixtures. The CLI parses the supplied program and can interpret the resulting Mid function without executing arbitrary JavaScript.

The initial scheduler suite passed in both toolkit modes. Type checking also traversed the imported Mid workspace and found an unused local function in the loop cloning implementation. Removing that definition allowed the strict check to complete. The expanded gate passed 55 items, including 91 Mid tests per mode and the existing planner tests. The first guest run completed in seven seconds. A second run, including package staging, scheduler tests and type checking, passed all four items in eleven seconds. These durations describe the gate executions. They are unsuitable for evaluating scheduler latency.

The reproducible entry points are available from the repository root.

```sh
npm run -s scx -w apps/scx -- examples/weighted.js --weights 33,100,305
npm run -s scx -w apps/scx -- examples/weighted.js --mid
npm run -s scx -w apps/scx -- examples/weighted.js
```

The first command gives the decisions without a guest. The second prints the entire Mid artifact. The third prints BPF C. The application README describes object creation and the isolated guest run. The full evidence is in `ttmp/2026/12/13/CTK-EBPF-001--compile-javascript-scheduling-policies-to-ebpf-for-sched-ext/sources/guest-disassembly.txt`.

## 7. What this establishes for compiler-toolkit

The program construction interface introduced for larger language implementations is also useful for a compiler with a single pure function. The resulting Mid artifact has enough information for interpretation, type checking and an independent target emitter. The application needed no new general scheduling abstraction in the toolkit.

The target-specific component remains an emitter for the accepted scalar operations and a fixed sched_ext binding. Clang supplies the actual BPF instruction selection, object encoding and metadata. The current evidence leaves the design of a general eBPF backend open. A second client that needs to carry typed kernel objects through branches would expose requirements the current scalar example cannot answer.

A useful next experiment would compare two versions of a policy that chooses between queues. One version could produce a small enumeration consumed by a fixed kernel binding. Another could express the queue operation directly in a target-specific IR. The decision criterion would be whether the second form enables a useful program that the scalar representation cannot express clearly. Either experiment must preserve the scheduler's control-flow obligations and keep the target callback observable in a real guest.

The compiler design is recorded in `fe64c67`, the JavaScript compiler and differential tests in `61f16fe`, and the guest proof and CLI in `55cd472`. No host scheduler was changed.

## Attachment under contention

The [guest trial](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/ttmp/2026/12/13/CTK-EBPF-001--compile-javascript-scheduling-policies-to-ebpf-for-sched-ext/sources/scx-lifecycle-serial.txt) added two concurrent threads making 1,024 attachment attempts each. The experiment adapted the structure of the Linux minimal and reload-loop tests. In one run 664 attempts succeeded. This count depends on interleaving. The meaningful observations are that attachment and release worked under contention, the next single attachment succeeded, and the new scheduler produced the expected 2, 1 and 4 millisecond requests for nice values 0, 5 and −5. The result applies to the tested guest configuration. It gives no measurement of actual CPU time granted to a task.
