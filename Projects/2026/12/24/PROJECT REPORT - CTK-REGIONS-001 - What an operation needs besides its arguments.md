---
title: "What an operation needs besides its arguments"
aliases:
  - CTK-REGIONS-001 report
  - CTK-HDL-001 report
  - One set of compiler passes for circuits and array programs
tags: [project, project-report, compiler-toolkit, compilers, ssa, regions, hardware, lowering, optimization]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: main
tickets: [CTK-HDL-001, CTK-REGIONS-001]
revision: "8641b84"
---

# What an operation needs besides its arguments

A small program adds up two sums. Both of them multiply by `x * x` in every round:

```text
f(n, m, x) = sum for i below n of (i + x * x)
           + sum for i below m of (i * (x * x))
```

A compiler should not compute `x * x` twice. The usual step for this looks for two operations of the same kind with the same arguments, and lets the second one use the result of the first. I wrote this step in a few lines and ran it on the program:

```text
as written:               f(3, 3, 5) = 153, f(0, 3, 5) = 75
the pass without scopes:  f(3, 3, 5) = 153, f(0, 3, 5) = TkError: %10 (mul) reads %5 before it is computed
```

The first call is still right. The second one is not, because its first sum has no rounds. The multiplication that was kept stands inside that sum, so nobody ever computes it. The two multiplications had the same kind and the same arguments. What the step did not look at is **where** each of them stands, and this is not in the list of arguments.

This report is about two changes to compiler-toolkit, a library for building compilers in TypeScript. [Pull request #139](https://github.com/go-go-golems/compiler-toolkit/pull/139) added what compilers for digital circuits need. [Pull request #143](https://github.com/go-go-golems/compiler-toolkit/pull/143) added what compilers for array programs need, and made both use the same code. The two kinds of programs look very different, and the same question decides whether a step is right for them: **what does an operation need besides its arguments, and who takes care of it when the operation is shared, removed, moved or copied?**

> [!summary] The argument in five steps
> - A compiler step that looks only at the kind and the arguments of an operation is short and often gives the right result. It breaks programs in which something else matters: the register that an operation writes, the body that it stands in, the block that it jumps to.
> - Circuits need a rule for removing: a write to a register matters only if somebody reads the register. Array programs need a rule for sharing: a value inside a loop body can be used only in this body. Each rule is one declaration or one check in a step that both share.
> - Copying is the hardest step, because it has to know everything. One function, `same`, copies operations with their jump targets, their bodies and the values that the bodies use from outside.
> - The reviews of the two pull requests found five mistakes. In every one, something was lost or overlooked that is not in the list of arguments.
> - The check of the program's structure sees some of these mistakes and not others. It cannot see that a note is missing.

**Status.** Both changes are in `main`, at revision [8641b84](https://github.com/go-go-golems/compiler-toolkit/commit/8641b8417a3addc8c3d086a08bd498f0c936005f). Section 8 says which tests ran. The work was done in other sessions than this report. I corrected the two findings of the last review, and wrote the report from the code, the two diaries and new runs. All output that is not marked otherwise was printed by [one script](_assets/ctk-regions-001-example.mjs), and [its output](_assets/ctk-regions-001-example.txt) is stored beside it.

## 1. Programs as values

The toolkit does not compile one particular language. It gives an author the parts to define an **intermediate representation**, or IR: a language for programs inside a compiler, made for the compiler and not for people. A compiler usually has several IRs, and each one is closer to the machine than the one before.

An IR of the toolkit is a list of **operations**. Each has a name, a number of arguments and some declarations. This is an operation for the logical AND of two bits:

```js
.op('and', { args: 2, commutative: true, eval: ([a, b]) => a & b })
```

`eval` says how to compute it. With it, the toolkit can run a program directly, without generating code. That is how all examples in this report ran. `commutative` says that the order of the arguments does not matter.

A program is made of **values**. A value is one use of an operation, with its arguments, and it stands for its result. The arguments are other values. In the printed form, every value with a result has a number, such as `%2`:

```text
%2 = and %a, %b
```

A value may also have **attributes**, fixed data such as the number in a constant or the name of a pin. Values stand in order in a **block**. A block ends with an operation that says where to go on, for example with a return or a jump to another block. The blocks of a function together are its control flow. Every value is computed at exactly one place in the text, and this form is called **static single assignment**, or SSA.

A compiler **pass** is a function that changes a program and keeps its meaning. This report needs four kinds of changes:

| Change | Example | What can go wrong |
|---|---|---|
| share | use one AND for two equal ones | the shared value does not exist where it is used |
| remove | delete a value that nobody uses | somebody used it in a way that is not an argument |
| move | compute a value before a loop and not in it | it runs although it should not have run |
| copy | write the program again in another IR | the copy has lost something |

## 2. A circuit: who reads the register?

### 2.1 One run is one clock cycle

A digital circuit consists of gates, which compute bits, and registers, which keep bits from one tick of the clock to the next. Between two ticks there is no order in time. All gates work at once.

The toolkit has programs with an order, so the first step is a convention: **one run of the function is one clock cycle**. An operation `reg` gives what a register holds during this cycle. An operation `next` says what it will hold in the following one. An operation `out` sets a pin that is visible outside.

Here two pins need the same bit. One computes `a & b`, the other `b & a`. A register saves the bit as well, but nobody ever looks at the register:

```text
fn step(%a, %b) {
  entry:
    %2 = and %a, %b
    out %2, "left"
    %3 = and %b, %a
    out %3, "right"
    %4 = reg "unused"
    next %4, %2
    ret %2
}
```

We want one AND, two outputs and no register.

### 2.2 Sharing

The pass `cse` (for common subexpression elimination) makes a text for every value from its kind, its arguments and its attributes. If the same text has been seen before, the later value is replaced by the earlier one. For an operation with `commutative: true`, the arguments are sorted first, so `and %a, %b` and `and %b, %a` get the same text. Operations with an effect, such as `out`, are never shared.

"Seen before" has to mean "computed on every way to this place". With several blocks, the pass follows the **dominator tree**. A block A dominates a block B if every way from the entry to B goes through A. The pass goes down this tree and forgets what it has seen in a block when it leaves the blocks below it.

### 2.3 Removing

The classical pass for removing is `dce` (dead code elimination). It deletes a value if it has no effect and nobody uses its result. On the circuit it achieves nothing for the register. `next` has an effect, so it stays. `next` uses `%4`, so the register stays too.

The effect of `next` is of a special kind. It changes one register and nothing else. If nobody reads this register, nobody can notice the write. The toolkit has a declaration for this:

```js
.op('next', { args: 2, effect: 'write', into: 0, result: false, eval: … })
```

`into: 0` means: this operation writes into the thing that argument 0 stands for. The pass `sweep` uses it. It does not ask which values can go, but which have to stay:

```text
sweep(function):
    live = everything whose effect is visible: outputs, returns, ordinary writes
    for each live value v, until nothing changes:
        the arguments of v are live
        every write with into, whose target is v, is live
    delete everything else
```

A write becomes live when its register does, and not the other way round. This also removes a register that computes its next value only from itself, such as a counter that nobody reads. `dce` never removes that one, because register and write use each other.

This is the circuit after `cse` and `sweep`:

```text
fn step(%a, %b) {
  entry:
    %2 = and %a, %b
    out %2, "left"
    out %2, "right"
    ret %2
}
```

And this is what each declaration is worth. The script leaves one out at a time, and runs `cse`, `dce` and `sweep`:

| Declarations | `and` | `out` | `reg` | `next` |
|---|---:|---:|---:|---:|
| `commutative` and `into` | 1 | 2 | 0 | 0 |
| without `commutative` | 2 | 2 | 0 | 0 |
| without `into` | 1 | 2 | 1 | 1 |

The author of an IR makes a promise with each of these words. `into` may only be declared if every reader of the written thing goes through the value at that argument. If the same register could be read by another `reg` operation with the same name, `sweep` would delete a write that somebody sees.

## 3. From words to bits

A hardware compiler begins with numbers and ends with single wires. The example is a decimal counter with four bits. In every cycle in which the input `on` is 1, it goes one step further, and after 9 it goes back to 0. As a program of words it has an addition, a comparison and two choices.

A **lowering** translates a program from one IR into another. It is a table with one entry for each operation: a function that gets the old value, a builder for the new program and the arguments, which have been translated already. For circuits, one thing was missing in the toolkit. One old value has to become several new ones, because a word of four bits becomes four wires. With `{ many: true }`, each old value stands for a list:

```js
const bits = tk.lower(Words, Gates, 'bits', { many: true })
  .op('eq', (v, b, [x, y]) => x.map((p, k) => b.not(b.xor(p, y[k]))).reduce((p, q) => b.and(p, q)))
  …
```

`x` and `y` are lists of bits here. Two words are equal if no pair of bits is different, so the function builds one XOR and one NOT for each pair, and connects the results with AND. An operation that only moves bits around needs no gate at all. It returns its lists in another order.

The translation is simple and wasteful. It builds a complete adder although one side is the constant 1. Four general passes repair that: `fold` computes what is constant, `tidy` has five rules such as `and(x, 1) = x`, and `cse` and `sweep` are those from Section 2. The translation gives 67 gates. The table shows how many are left after each pass:

| | after `fold` | after `tidy` | after `cse` | after `sweep` |
|---|---:|---:|---:|---:|
| round 1 | 67 | 50 | 45 | 40 |
| round 2 | 39 | 33 | 33 | 31 |
| round 3 | 31 | 31 | 31 | 31 |

One round is not enough, because the passes make work for each other. When a rule replaces a gate by a constant, another gate can be computed that had a variable argument before. So the passes run until a whole round changes nothing. The round that changes nothing is the proof that the work is finished.

Is it still the same counter? This one is small enough to try everything. It has 16 states and one input with two values. The script starts both programs in each of these 32 situations and compares the output and the next state. All 32 agree, directly after the translation and at the end. Real circuits have too many states for this. The [tutorial](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/docs/circuits.md) runs both programs with random inputs after every pass instead, which finds most mistakes and proves nothing.

## 4. An array program: who runs the body?

### 4.1 Regions

The second kind of program computes with arrays. Its typical operation is a loop with a result, such as the sum of the first `n` entries of an array `t`. One could write it with blocks and jumps. But then the compiler no longer sees that it is a sum. It would have to find that out again before it could unroll the loop, or give it to a graphics processor.

The toolkit has **regions** for this. A region is a block that belongs to a value. The value is its **owner**. The block has parameters of its own, and ends with `yield`, which gives results back to the owner:

```text
fn prefix(%n, %t) {
  entry:
    %2 = sum %n { (%3):
      %4 = load %t, %3
      yield %4
    }
    ret %2
}
```

`%2` is the sum, and it owns the body in braces. `%3` is the parameter of the body, the index. The body exists once in the program. How often it runs, and with which index, is decided by `sum` alone, in its `eval` function: `n` times, and never if `n` is 0.

The value `%4` uses `%t`, which is not a parameter of the body. It comes from outside. Such a value is **captured**. The list of arguments of `sum` is only `%n`. So here is the central fact about regions: **`sum` needs `%t`, and its arguments do not say so.**

The rule for visibility follows from who runs what:

```mermaid
flowchart TD
    F["function: %n, %m, %x"] --> A["first sum"]
    F --> B["second sum"]
    A --> AB["its body: index %4, product %5"]
    B --> BB["its body: index %8"]
    AB -. "not allowed: this body may not have run" .-> BB
    style AB fill:#e8f1fb,stroke:#3b6ea8
    style BB fill:#e8f1fb,stroke:#3b6ea8
```

A body may use everything that has been computed before its owner, in the function and in the bodies around it. Nobody outside may use what is computed inside, and neither may the body beside it. The only way out is `yield`.

The pass `verifySSA` checks this rule. It found the mistake of the introduction without running the program:

```text
%10 (mul) in a region of %7 (sum) uses %5, which is not visible there
```

### 4.2 Sharing again

The real `cse` needs only a small addition to handle bodies. When it comes to a value with regions, it goes through each body with everything it has seen so far, and forgets afterwards what the body added:

```text
values(list):
    for each v in list:
        if v has regions:
            for each region r of v:
                added = values(r)
                forget added
        else look v up, share it or remember it
```

This is the same rule as with the dominator tree: what has been computed in a part of the program can be used below it and not beside it. One pass can therefore handle both, and circuits and loops share it.

In the example, `cse` now leaves the two products `x * x` alone. That is correct, and it is not yet good, because the product is computed again in every round of both loops.

### 4.3 Moving

The pass `hoist` moves a value out of a body if it needs nothing from this body. `x * x` does not need the index, so it moves in front of the first sum. The same happens with the product in the second sum. Now both stand in the same block, and `cse` can share them. The program has two multiplications left of three, one in front of the loops and one in the second body:

```text
    %5 = mul %x, %x
    %3 = sum %n { (%4):
      %6 = add %4, %5
      yield %6
    }
    %7 = sum %m { (%8):
      %10 = mul %8, %5
      yield %10
    }
```

`f(3, 3, 5)` is 153, and `f(0, 3, 5)` is 75, as in the program that was written.

"Needs nothing from this body" has to include the captured values. If the value that moves is itself a loop, its arguments are not enough. `hoist` therefore collects the arguments and everything that the regions use from outside of themselves.

There is a second danger. The body may never run, and in front of the loop the value is always computed. For a multiplication this is only a waste. A division by zero is an error. An operation that can fail says `speculate: false`, and `hoist` then leaves it in the body unless the owner promises that the body runs. The script has a second operation, `sum1`, which always runs its body at least once and declares `runs: () => true`:

| | place of the division after `hoist` | `f(0, 6, 0)` | `f(3, 6, 2)` |
|---|---|---|---|
| `sum` | still in the body | 0, as before | 12 |
| `sum1` | in front of the loop | division by zero, as before | 12 |

Nothing in the toolkit can check `speculate` and `runs`. Both are statements about the `eval` function of an operation, and only its author knows whether they are true. An operation that can fail and does not say so will be moved.

### 4.4 Removing again

A write to a register can also stand inside a body. Here a register is written only in cycles in which `on` is 1:

```text
    %1 = reg "live"
    %2 = reg "dead"
    enabled %on { (%3):
      next %1, %3
      yield
    }
    enabled %on { (%4):
      next %2, %4
      yield
    }
    ret %1
```

This program needs both rules at once. The function returns `%1`, so the register `live` is read, and by `into` its write has to stay. The write stands in a body, so the first `enabled` has to stay as well, together with the parameter and the `yield` of the body. The second `enabled` exists only for a write that nobody sees, and it has to go with everything in it.

`sweep` got two more lines for this. If a value is live, the owner of its body is live. If an owner is live, the parameters and the `yield` of its bodies are live. After the pass, the second `enabled`, its write and the register `dead` are gone.

This example shows what one implementation for both kinds of programs is worth. A pass for circuits that knows no bodies would delete the first `enabled`, whose result nobody uses. A pass for loops that knows no registers would keep both.

## 5. Copying

### 5.1 What `same` has to know

Many operations are the same before and after a lowering. A return stays a return. Before these changes, the author of a lowering wrote a small function for each of them. Now `.same('load', 'ret')` says that both IRs have the operation and that it should be copied.

A first version of this copy is one line: the same operation, with the translated arguments and the same attributes. The table shows what this line forgets.

| Part of the old value | What the copy needs | In the first version of #139 |
|---|---|---|
| arguments | the values that they were translated to | copied |
| attributes | the same data | copied |
| target of a jump | the block that stands for the old target | lost: the attributes were taken for the target |
| arguments that go along with a jump | how many go to which target | lost |
| inputs of a **phi**, a value that depends on the way by which its block was reached | the translated inputs, each with its block. They can be computed later in the text | lost |
| regions | new bodies, with new parameters, that capture the new values | came with #143 |
| notes of an analysis about a body | the same notes | came with the review of #143 |

For a body, the copy cannot simply go through the values and translate the arguments. It first needs new parameters, and the values in the body then have to refer to these. The implementation uses the same way that an author uses to build a body:

```text
same(v):
    args   = what the arguments of v were translated to
    bodies = for each region r of v:
                 a function that gets a builder and the new parameters,
                 binds the old parameters of r to them,
                 translates the values of r one after the other,
                 and returns what the yield of r gives
    build the operation with args, the attributes and these bodies
```

A captured value needs no special case. It was translated before the owner, so it is found in the same table as every other value. If it is missing there, the program or the lowering is wrong, and the toolkit stops with a message that names both values.

### 5.2 A body can be translated several times

The function that translates a body is also available to authors, as `inner.body(region, builder, parameters)`. Each call translates the body again, at the place where the builder stands. This makes unrolling a loop short. If `n` is known to be 4, the sum becomes four loads and four additions:

```js
.op('sum', (v, b, _args, _blocks, inner) => {
  let total = b.const(0);
  for (let i = 0; i < 4; ++i)
    total = b.add(total, inner.body(v.regions[0], b, [b.const(i)])[0]);
  return total;
})
```

The result has no regions any more, and gives 9 for the array `[3, 1, 4, 1]`, as the loop did. The index has become a constant in each of the four copies, so later passes can compute with it.

The generation of text works in the same way. An author says what line a loop begins and ends with, and asks for the body in between:

```js
let sum0 = 0;
for (let i0 = 0; i0 < n; ++i0) {
  const v4 = t[i0];
  sum0 = (sum0 + v4) | 0;
}
```

In all three cases, the copy, the unrolled loop and the text, the owner decides where the body goes, and one function takes care of what the body refers to.

## 6. Five mistakes with one cause

Both pull requests were reviewed automatically, after their own tests had passed. The reviews made five findings, and all five were right. For this report I ran eight small programs on the versions before and after the corrections. The last row stands for two of them, a clone and a lowering with `.same`, which gave the same results:

| Program | Before | After |
|---|---|---|
| copy a jump with `.same('br')` | `branch target [object Object] is not a block of f` | runs, gives 7 |
| `sweep` on an expression whose last operation writes a register | the last operation is erased | it stays |
| `cse` with the attribute `1n` twice | `Do not know how to serialize a BigInt` | one value left |
| `cse` with two different symbols as attributes | both are the first symbol | two symbols |
| give a parameter another type, then ask a stored analysis | parameter `f64`, analysis `i32`, addition `i32` | refused with a message |
| give a parameter of a read-only copy another type | the read-only copy is changed | refused with a message |
| put a note on a body, then copy the program | the note is gone | the note is there |

The third and fourth row are one finding, and so are the fifth and sixth. In each finding, something mattered that is not in the list of arguments:

- **The target of a jump** is a block and not a value. The copy handled values.
- **The last operation of an expression** is used by whoever asked for the expression. No value in the program has it as an argument. `sweep` treated it like any other write and found no reader.
- **The attributes** are part of what a value computes. The text that `cse` compares has to tell all possible attributes apart, also those for which JavaScript has no text.
- **The type of a parameter** is used by everything that was computed from it: the types of other values, and the stored results of analyses.
- **The notes on a body** are stored outside of the program, in a table beside it. The copy looked at the program.

The mistake with the symbols is the worst of the five. The program ran and gave a wrong result. A mistake that stops with a message is noticed by the first person who needs the feature. A wrong result may not be noticed at all.

### 6.1 A type is given once

The finding about types could be corrected in two ways. The review named both: record every change of a type, or allow the type to be given only once.

Recording is needed in any case. The toolkit counts the changes of each function, and an analysis is computed again if the count has gone up. `typed()` changed the type and did not count. So the stored analysis was considered valid.

But recording is not enough. In `add(x, x)`, the type of the addition was computed from `x` when the addition was built. After `x` has become `f64`, the addition is still `i32`, and so is everything that was computed from it. To change a type correctly, one would have to compute the types of all dependent values again, through the bodies and back out through their owners.

So a type can be given once. If it is known at the beginning, it belongs to the creation of the parameter. If it is added later, this is recorded as a change, because an analysis can have seen the parameter without a type. A second, different type is an error:

```text
%x (param) has the type "i32" already: typed("f64") cannot change it
```

`typed()` was new in this pull request. Nobody could depend on the freedom that was taken away.

### 6.2 What the check of the structure can see

`verifySSA` checks that every value is visible where it is used, and computes the declared types again. It is natural to rely on it after every step. The table compares it with three mistakes of this report:

| Mistake | `verifySSA` |
|---|---|
| a value of one body is used in the body beside it | `%10 (mul) in a region of %7 (sum) uses %5, which is not visible there` |
| a parameter has got a second type | `%1 (add) has the type i32, its arguments say f64` |
| the copy has lost a note on a body | accepted |

The first two make a program that contradicts itself. The check needs only the program to see that. The third program is a correct program. Only somebody who has seen the original can know that something is missing. The same holds for a write that was removed although somebody reads the register. What is left is well formed.

Such mistakes need a comparison with the original: run both and compare the results, as in Section 3, or compare the notes of both. The new test for the notes does this for four ways of copying: a clone, a clone of a read-only copy, and `.same` in both kinds of lowering. The review had only named the clone. The lowering had the same mistake. I found it by asking which other code makes a new body from an old one.

## 7. One implementation for two clients

The compiler for array programs had been developed outside of this repository, with its own copy function, called `keep`. The one for circuits had brought `same`. Both did almost the same thing. #143 could have added the second function.

The diary of the ticket gives the reason against it: every correction of jump targets, phi inputs and visibility would have to be made twice. Section 6 shows that this was not a theoretical concern. Three of the five findings are in `same`, in `sweep` and in the cloning of a program, and both clients use all three.

The price was small. In an isolated copy, the array compiler replaced its 12 calls of `keep` by `same`. According to the diary, 86 tests on the processor and 28 on the graphics processor passed after that. One place in the repository had to change: `packages/meaning` calls the functions of a lowering directly, and now has to pass the fifth argument, which translates bodies.

What the two clients do not share is also visible in the declarations. `into` and `commutative` came from circuits, `regions`, `speculate`, `runs` and types from array programs. The passes ask for each of these separately. None of them asks which kind of program it has.

## 8. What was checked, and what was not

| What | Where | Result |
|---|---|---|
| Tests of the toolkit, final code of #143 | the project's test server, x86-64, internal checks off and on (request r12541) | passed: 125 and 125 |
| Five test suites, #143 before the last review | Linux on AArch64, from its diary | 60 of 60 items passed |
| Array compiler with `same` in place of `keep` | isolated copy, from the diary | 86 and 28 tests passed |
| Type checks of the toolkit and four apps, both logic engines among them | `main` at 8641b84, on a laptop | no errors |
| Three tests of the logic engines, by name | `main` at 8641b84, on a laptop | passed |
| The script of this report | `main` at 8641b84, on a laptop | the output that is stored here |

Some things have not been checked:

- **GitHub's test job has not finished.** Both #143 and #146, the last part of the logic engines, were merged before their jobs were done. The job for `main`, which is the first to test the two together, was running when this report was written.
- **The project's full check has not run for #143.** It covers all compilers in the repository, on x86-64 and AArch64. The description of the pull request asked for it before the merge. The machines could not be reached from the session that made it.
- **QuickJS was not tested with the last correction.** The toolkit must also run on this small JavaScript engine. The code before the correction passed there, according to the diary.
- **No speed was measured.** Nothing here says how much time the new passes take on a large program.

And some things the toolkit does not do yet:

- A body is a single block. Jumps between regions are not possible.
- A value has one result. An adder that gives a sum and a carry needs two operations.
- A lowering into an IR with other types gives each parameter its old type, and by Section 6.1 the type cannot be replaced afterwards. No code in the repository needs this yet. It would need a function that translates types.

## 9. What to keep in mind

- The arguments are only one kind of connection between operations. Others are the block that an operation stands in, the target of a jump, the thing that it writes to, the values that its bodies use, its type, and notes that are stored elsewhere.
- For each compiler step, ask about all of these connections and not only about arguments. A step that shares values has to ask where they exist. A step that removes values has to ask who can notice. A step that moves values has to ask whether they would have run. A step that copies has to ask everything.
- Ask what has to stay, and not what can go. Then a cycle of values that only use each other needs no special rule.
- A test in which every loop runs does not see a value that was computed in the wrong loop. Zero rounds is a case of its own.
- A program can be well formed and still lack something. The check of the structure sees contradictions. For losses, compare with the original.
- If a value has been computed from a fact, changing the fact is more than writing a new one. Either compute everything again that depends on it, or do not allow the change.
- When a mistake has been found in one function that copies, look for the other functions that copy.

## Source and experiment guide

The links point to revision `8641b84`.

- **Passes:** `fold`, `dce`, `cse`, `sweep`, `hoist` and `verifySSA` are in [`src/std/passes.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/src/std/passes.ts) (2, 4, 6.2).
- **Lowerings:** `same`, lists of values and `inner.body` are in [`src/lower.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/src/lower.ts) (3, 5). The generation of text is in [`src/emit.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/src/emit.ts).
- **Types and notes:** `typed` is in [`src/value.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/src/value.ts), `copyEntries` in [`src/attributes.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/src/attributes.ts) (6).
- **Corrections after the reviews:** [`8d0ca40`](https://github.com/go-go-golems/compiler-toolkit/commit/8d0ca40d) for #139, [`13efc4f`](https://github.com/go-go-golems/compiler-toolkit/commit/13efc4f2) for #143.
- **Tests:** [`circuits.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/test/circuits.test.ts) and [`regions.test.ts`](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/test/regions.test.ts). The last two of the second file belong to Section 6.
- **To learn the parts:** the tutorial [Compiling circuits](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/docs/circuits.md), and section 20 of the [guide](https://github.com/go-go-golems/compiler-toolkit/blob/8641b8417a3addc8c3d086a08bd498f0c936005f/packages/toolkit/docs/guide.md) for regions, types and text. The tutorial's counter has one more pass, for flip-flops that can keep their value by themselves, so its numbers of gates are 55 and 19 and not 67 and 31.
- **Diaries:** the tickets CTK-HDL-001 and CTK-REGIONS-001 in `ttmp/2026/12/` of the repository.

To run the script, give it a clone that has the three revisions: `node _assets/ctk-regions-001-example.mjs CLONE`. It needs Node 22.18 or later and nothing else. It unpacks three versions of the toolkit into a temporary folder and takes a few seconds.

| Results | Revisions |
|---|---|
| Sections 1 to 5, and the column "after" in Section 6 | `8641b84` |
| "before" for the jump, the last operation and the attributes | `b7e86ec8`, the last commit of #139 before its review |
| "before" for the types and the notes, and the last two rows of 6.2 | `1f606c42`, the last commit of #143 before its review |

Related: [[PROJECT REPORT - CTK-CIRCUIT-003 - Where the slope of a transistor comes from when nobody writes it down|the report on analog circuits]], which uses the same toolkit for circuits of another kind, and [[PROJECT REPORT - CTK-LOGIC-002 Phase 4 - What a finished part takes for granted about the others|phase 4 of the logic engines]], which asks a similar question about two features of one engine.
