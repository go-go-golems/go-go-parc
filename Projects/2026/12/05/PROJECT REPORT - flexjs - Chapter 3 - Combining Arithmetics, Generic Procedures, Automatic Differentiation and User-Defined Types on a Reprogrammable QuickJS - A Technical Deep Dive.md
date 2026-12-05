---
title: "flexjs, chapter 3: arithmetic variations on a reprogrammable QuickJS"
aliases:
  - flexjs chapter 3 report
  - SDF chapter 3 in JavaScript
  - SDF-QJS-001 report 1
tags: [project, javascript, quickjs, scheme, sdf, generic-procedures, automatic-differentiation]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs
ticket: SDF-QJS-001
branch: sdf-qjs-001-flexjs
source_revision: 2c528bf
---

# flexjs, chapter 3: arithmetic variations on a reprogrammable QuickJS

*Software Design for Flexibility* (SDF), by Chris Hanson and Gerald Jay Sussman, teaches a style of programming in which a program is built so that its behavior can be extended later without rewriting it. The book's code is MIT Scheme. **flexjs** is a project that runs the book's examples in JavaScript instead, on a copy of QuickJS that has been modified so that JavaScript code can redefine what the arithmetic operators mean. Chapter 3, "Variations on an Arithmetic Theme", is the book's most demanding chapter for such a port, because its subject is redefining arithmetic. Every example in it assumes that `+` is a variable that a program can rebind.

This report covers how chapter 3 was ported: the engine change that makes operator redefinition possible, the runtime library that reproduces SDF's arithmetic and generic-procedure machinery, the two larger packages (automatic differentiation and user-defined types with the adventure game), and the test harness that compares every ported block with the output printed in the book. All five sections of the chapter are ported. The harness compares 69 printed outputs and reports no differences other than three outputs the book itself gets wrong, which an independent extraction of the book had already recorded.

> [!summary]
> - **One engine patch makes JavaScript's operators rebindable.** QuickJS calls a user-installed hook when an operand of `+ - * / % ** < <= > >=` (or of unary `-`, `+`, `++`, `--`) is an object. Numbers, strings and BigInts take the engine's fast paths and never reach the hook, so numeric code is not slowed down, and `1 + 2` is always 3.
> - **SDF's arithmetic machinery is ported as plain JavaScript data.** An arithmetic is a record of operations with applicability predicates; installing one rebinds both a set of exported procedures (`add`, `sin`, …) and the operator hook. Generic procedures, tries, caches, and the most-specific and chaining dispatch stores are ported with the book's semantics, including its error messages.
> - **Two SDF mechanisms needed an explicit JavaScript counterpart.** Rules added to the *installed* `+` must reach the generic procedure behind it (SDF's procedure extractors), and the operator hook must decline to handle objects no rule covers, or string concatenation breaks under a generic arithmetic.
> - **Every block is checked against the book.** 69 outputs are compared: 64 exactly or within numeric tolerance, 3 as recorded book errata, and the 10 transcript outputs of the random adventure game on the lines that do not depend on randomness. Section coverage is §3.1 39/39, §3.2 32/34 (2 skipped, no input exists), §3.3 39/39, §3.4 19/19, §3.5 43/43.

## 1. Why port SDF to JavaScript, and what makes it hard

SDF's examples rely on three properties of Scheme. First, arithmetic operators are ordinary procedures bound to ordinary names: `(+ a b)` calls whatever procedure the name `+` refers to, and the book's `install-arithmetic!` changes that binding. Second, procedures are first-class and can carry metadata that other code can find. Third, symbols and lists are cheap data, so an arithmetic on symbols can return the expression `(+ a b)` as a value.

JavaScript has the second and third properties. Functions are values, `WeakMap` can attach metadata to them, and an array of a symbol object and two operands represents an expression. The first property is missing. In JavaScript, `a + b` is syntax. Its semantics are fixed by the language specification: the operands are converted with `ToPrimitive`, which calls `valueOf` or `toString`, and the result is a number or a string. No user code can make `a + b` return an array.

The project's analysis (ticket SDF-QJS-001, in the repository's `ttmp/` directory) considered two ways around this. The first was to write a JavaScript interpreter in JavaScript, in which operators could be redefined. That interpreter (called *fjs* in the ticket) is still planned, because chapter 5 of the book builds interpreters and needs one. For chapter 3 it would be the wrong tool: the examples would then run on an interpreter, not on JavaScript. The second way, which was taken, is to modify the engine in one place, so that the host JavaScript itself can redefine its operators on objects.

The repository is `/home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs`. The code is in `flexjs/`, and its layers are:

```mermaid
graph TD
  subgraph L0["L0: engine (flexjs/engine)"]
    Q["QuickJS (the macro fork imported in the ticket)"] --> P["patches/01-operator-hook.patch<br/>JS_SetOperatorHook, module qjs:ops"]
  end
  subgraph L1["L1: runtime (flexjs/runtime, plain JavaScript)"]
    C["sym, predicates, applicability,<br/>generic procedures, trie"] --> A["operators, operations, arithmetics,<br/>numeric / symbolic / function / generic arithmetic"]
    A --> I["install.js: live bindings + operator hook"]
    I --> AD["automatic-differentiation/ (§3.3)"]
    C --> UDT["user-defined-types/ (§3.5)"]
  end
  subgraph T["examples and tests"]
    E["examples/ch3/*.js: one file per section,<br/>an array of ported book blocks"] --> G["test/golden.js: compares with the book"]
    U["test/unit/*.test.js"]
  end
  P --> I
  I --> E
  AD --> E
  UDT --> E
  style P fill:#ffe9b3
  style G fill:#d6f0d6
```

The runtime is about 2,000 lines, the automatic-differentiation package 630, the user-defined-types package 1,700, the chapter 3 example files 1,000, and the tests 1,000.

## 2. The operator hook

### 2.1 Where the hook sits in the engine

QuickJS executes bytecode in a function called `JS_CallInternal`. For an opcode such as `OP_add`, the interpreter first tries a fast path: if both operands are small integers or floats, it computes the result inline. Otherwise it calls a *slow path* function, `js_add_slow`, which handles strings, BigInts and objects. The arithmetic and relational operators have the same structure (`js_binary_arith_slow`, `js_relational_slow`, `js_unary_arith_slow`, and the increment functions).

The patch adds a check at the start of each slow path. If a hook is installed and an operand is an object, the slow path calls the hook *before* converting the operands with `ToPrimitive`:

```c
/* the two-operand guard used by the binary slow paths */
#define JS_OPERATOR_HOOK2(ctx, sp, opcode)                                    \
    do {                                                                       \
        if (unlikely(!JS_IsUndefined((ctx)->operator_hook)) &&                 \
            (JS_VALUE_GET_TAG((sp)[-2]) == JS_TAG_OBJECT ||                    \
             JS_VALUE_GET_TAG((sp)[-1]) == JS_TAG_OBJECT)) {                   \
            int hook_ret_ = js_operator_hook(ctx, sp, 2, opcode);              \
            if (hook_ret_)                                                     \
                return hook_ret_ < 0 ? -1 : 0;                                 \
        }                                                                      \
    } while (0)
```

`js_operator_hook` calls the hook with the operator's name and the operands, `hook("+", a, b)`. If the hook returns a designated symbol, `NOT_HANDLED`, the slow path continues with the standard semantics and the operands are untouched. Any other return value, including `undefined`, becomes the result of the expression, and the operands are freed. An exception thrown by the hook propagates as an exception of the expression.

From JavaScript, the hook is set through a built-in module:

```js
import { setOperatorHook, NOT_HANDLED } from "qjs:ops";
setOperatorHook((op, a, b) => /* a result, or */ NOT_HANDLED);
```

The design follows from three requirements:

- **Numeric code must not slow down.** Placing the check in the slow paths means that an expression whose operands are numbers never reaches it. The check itself is one comparison against `undefined` when no hook is installed.
- **The hook must be able to refuse.** Under an arithmetic on symbols, `"x=" + v` with a string must still concatenate. A sentinel return value lets the hook say "not mine" without throwing.
- **The JavaScript surface must stay small.** One module with two functions (`setOperatorHook`, `getOperatorHook`) and one symbol, rather than per-class operator tables as in proposals for operator overloading in the language.

Unary operators are hooked under the names `neg` and `pos`. `++` and `--` are hooked as `inc` and `dec`: the hook returns the new value, and for `x++` the expression still evaluates to the old object. `==` and `!=` are not hooked, because object identity is decided inline in the interpreter, and changing it would change the meaning of every comparison in every library. Template literals convert their substitutions to strings before any operator runs, so `` `${obj}` `` never calls the hook; the runtime uses template literals for exactly this reason.

### 2.2 The consequence for the examples: two numbers are always JavaScript numbers

Because numbers never reach the hook, `1 + 2` is 3 under every installed arithmetic. In SDF, `(+ 1 2)` under a symbolic arithmetic that does not include numbers could return the list `(+ 1 2)`. Block 3.1:10 of the book shows exactly this: under `symbolic-arithmetic-1`, `(+ 'a 'b)` is `(+ a b)` and `(+ 1 2)` is `(+ 1 2)`. The JavaScript port writes the second expression as `add(1, 2)`, a call to the installed procedure, which does reach the arithmetic. This is the one systematic rewriting the examples require, and the example files state it where it occurs:

```js
// 3.1:10, under symbolicArithmetic1
block("3.1:10", () => [a + b, add(1, 2)]),   // (+ a b) | (+ 1 2)
```

The same rule covers booleans: `true + false` is the number 1 in JavaScript, so exercise 3.1's boolean arithmetic is only reachable through `add`, `mul` and friends.

## 3. Arithmetics as data (§3.1)

### 3.1 The structures

Section 3.1 builds arithmetic out of three kinds of record:

- An **operator** is a name with an arity, such as `+` (binary) or `sin` (unary). SDF has 39 operators; the port lists them in `runtime/operators.js`.
- An **operation** pairs an operator with an *applicability* (a list of predicate lists, one predicate per argument) and a procedure. `makeOperation(sym("+"), matchArgs(isNumber, isNumber), (x, y) => x + y)` is the numeric addition.
- An **arithmetic** is a name, a domain predicate, a list of base arithmetics, and two maps: from constant names (`additive-identity`, …) to values, and from operators to operations.

`makeArithmetic(name, domainPredicate, bases, getConstant, getOperation)` builds an arithmetic by asking the two generator functions for every constant and operator that *all* of its bases have. That rule has a visible consequence: an operator that one base lacks disappears from the combination, so an arithmetic extender must provide every operator of its base, even if only to signal an error. The port reproduces the rule exactly, and exercise 3.2's vector arithmetic had to follow it.

Combinators build new arithmetics from old ones. `addArithmetics(a1, a2)` makes each operation a union of the two (the first applicable one runs). `extendArithmetic(extender, base)` builds an arithmetic over a base and adds it to the base. The book's two main extenders are:

```js
// runtime/standard-arith.js (abridged)
export function symbolicExtender(baseArithmetic) {
  const basePredicate = arithmeticDomainPredicate(baseArithmetic);
  return makeArithmetic("symbolic", isSymbolic, [baseArithmetic],
    (name, baseConstant) => baseConstant,
    (operator, baseOperation) =>
      makeOperation(operator,
        anyArg(operatorArity(operator), isSymbolic, basePredicate),  // at least one symbolic argument
        (...args) => [operator, ...args]));                          // build the expression
}

export function functionExtender(codomainArithmetic) {
  // (+ f g) is the function x => (+ (f x) (g x)), computed in the codomain arithmetic
  …
      (...things) => (...args) =>
        applyOperation(codomainOperation, things.map((t) => (isFunction(t) ? t(...args) : t)))
}
```

`combinedArithmetic` is `extendArithmetic(symbolicExtender, numericArithmetic)`: numbers are added as numbers, and any combination involving a symbol becomes an expression.

### 3.2 Installing an arithmetic

SDF's `install-arithmetic!` rebinds the global names `+`, `-`, `sin`, `cos`, and so on. JavaScript code reaches an arithmetic through two channels, and `installArithmetic` in `runtime/install.js` updates both:

1. **Named procedures.** The module exports `let` bindings, `export let add, sub, mul, …, sin, cos, …`. ES module imports are live: a module that wrote `import { sin } from "./runtime/index.js"` sees the new procedure after `installArithmetic` assigns `sin = …`. This is the closest JavaScript equivalent of rebinding a global Scheme name.
2. **Operators on objects.** `installArithmetic` builds a hook from the arithmetic's binary operations and installs it with `setOperatorHook`.

The n-ary procedures are wrapped as SDF wraps them: `add()` returns the additive identity, `add(x)` returns `x`, and `add(a, b, c)` folds left. `withArithmetic(arithmetic, thunk)` installs an arithmetic for the duration of a call and restores the previous bindings and hook afterwards; the harness relies on it to keep blocks from leaking state into later files.

The hook itself is short. It looks up the operation for the hooked name, checks the operation's applicability against the arguments, and declines if it does not apply:

```js
// runtime/install.js, makeOperatorHook (abridged)
return function operatorHook(name, x, y) {
  let operation, args;
  switch (name) {
    case "pos": return domain(x) ? x : NOT_HANDLED;
    case "inc": operation = plus;  args = [x, 1]; break;
    case "dec": operation = minus; args = [x, 1]; break;
    case "neg": operation = table.get(name); args = [x]; break;
    default:    operation = table.get(name); args = [x, y];
  }
  if (operation === undefined || !isApplicableQuiet(operation.applicability, args)) return NOT_HANDLED;
  …   // generic procedures: see §4.2 and §6.3
  return operation.procedure(...args);
};
```

The applicability check is what keeps `"x=" + sym("a")` a string concatenation under the combined arithmetic: the symbolic `+` applies only when an argument is symbolic and the others are in the base domain, and a string is neither.

### 3.3 A trace: Störmer's integrator on symbols

The book's first example is a numerical integrator, written once and run on numbers and on symbols. In JavaScript the integrator is ordinary code with ordinary operators:

```js
function stormer2(F, h) {
  return (history) =>
    2 * x(0, history) +
    -1 * x(1, history) +
    (h ** 2 / 12) *
      (13 * F(t(0, history), x(0, history)) +
        -2 * F(t(1, history), x(1, history)) +
        F(t(2, history), x(2, history)));
}
```

With the combined arithmetic installed and a history whose values are symbols (`xt`, `xt-h`, `xt-2h`) and step `h` a symbol, evaluation proceeds as follows. `x(0, history)` is the symbol `xt`, a `Sym` object. `2 * xt` therefore has an object operand, so `js_binary_arith_slow` calls the hook with `("*", 2, xt)`. The hook finds the combined arithmetic's `*`, whose symbolic alternative applies (one argument symbolic, the other a number), and returns the array `[*, 2, xt]`. That array is itself an object, so the next `+` also reaches the hook, and so on up the expression. `h ** 2` becomes `(expt h 2)` through the hook name `**`. `F(t, x)` is `-x`, which reaches the hook as `neg` and becomes `(negate xt)`. The result printed by the runtime's MIT-compatible printer is the book's 3.1:26 output:

```text
(+ (+ (* 2 xt) (* -1 xt-h)) (* (/ (expt h 2) 12) (+ (+ (* 13 (negate xt)) (* -2 (negate xt-h))) (negate xt-2h))))
```

JavaScript's `+` associates left, as Scheme's n-ary `+` folds left, so `a + b + c` produces `(+ (+ a b) c)` with the book's shape. The same function run on numbers takes the fast paths throughout and never calls the hook.

The function extenders are reached the same way. JavaScript functions are objects to QuickJS, so under `extendArithmetic(pureFunctionExtender, combinedArithmetic)` the expression `(cos + sin)(a)` calls the hook with two functions, gets back a function, and applies it: the result is `(+ (cos a) (sin a))` (block 3.1:30). Under the coercing `functionExtender`, a number is treated as a constant function, so `(1 + cos)(a)` is `(+ 1 (cos a))` (block 3.1:32).

## 4. Generic procedures (§3.2)

### 4.1 Dispatch stores

An arithmetic built from combinators is fixed when it is built: adding a new kind of number means rebuilding it. Section 3.2 replaces the operations with *generic procedures*, whose behavior is a set of rules that can grow after the procedure has been created and installed.

A generic procedure in the port is a JavaScript function created by `genericProcedureConstructor(dispatchStoreMaker)(name, arity, defaultHandler)`. Its metadata (name, arity, store) is kept in a `WeakMap` keyed by the function. A *dispatch store* holds the rules: each rule is a list of predicates (one per argument) and a handler. Calling the procedure asks the store for a handler that applies to the arguments and calls it, or calls the default handler, which signals `Inapplicable generic procedure`.

```js
// runtime/generic.js (abridged)
const theGenericProcedure = function (...args) {
  const handler = store.getHandler(args) ?? store.getDefaultHandler();
  return handler(...args);
};
META.set(theGenericProcedure, { name, arity, store });
```

The simple store keeps its rules newest first and returns the first that matches, as SDF's does. A *generic arithmetic* is an arithmetic whose domain is `any-object` and whose operations are generic procedures without rules. `addToGenericArithmetic(g, numericArithmetic)` adds each numeric operation as a rule, and `extendGenericArithmetic(g, symbolicExtender)` adds a symbolic arithmetic *over g itself*, so that symbolic expressions can contain anything g knows about, including later additions. Block 3.2:22 shows the effect: with the function extension added after the symbolic one, an unknown function `c` applied to a symbolic argument is kept as the expression `(c (+ 3 a))` inside a larger expression.

### 4.2 The hook must decline what no rule covers

A generic arithmetic's operations accept any object, by construction: their applicability is `any-object`. With the hook as written in §3.2, `"x=" + v` would then always call the generic `+`, and the call would fail with `Inapplicable generic procedure` when no rule covers a string. The port's hook therefore asks one more question when the operation's procedure is a generic procedure: does any rule apply? If the store has no handler for these arguments, the hook returns `NOT_HANDLED` and JavaScript's semantics continue. The decision is made per call, so a rule added later is seen immediately.

### 4.3 What could not be ported

Two code blocks of §3.2 are skipped. Blocks 3.2:24 and 3.2:25 show the output of an algebraic simplifier (with exact rationals such as `-1/4`) and of a common-subexpression eliminator. Neither program is part of the SDF software distribution, so there is no input to port. They are counted as skipped, with the reason printed by the harness.

## 5. Tries and caches (§3.4)

Section 3.4 is about the cost of dispatch. A simple store tests every rule's predicates in turn. The book's first improvement is a *trie* (prefix tree) keyed by predicates: each edge is a predicate, a path from the root is a list of predicates, and a lookup follows every edge whose predicate accepts the next argument. The port's `runtime/trie.js` reproduces SDF's `trie.scm`, including its error message for a failed lookup:

```text
3.4:10   (get-a-value a-trie '(-4))   ;Unable to match features: (-4)
3.4:11   ((even-number) (negative-number))
```

The book measures dispatch by counting predicate calls during `(fib 20)` under a full generic arithmetic with the trie store (block 3.4:14). The port's `withPredicateCounts` wraps every registered predicate with a counter. Its counts are 109,452 for `symbolic`, `function` and `number`, and 54,726 for `any-object`; the book prints 109,453 and 54,727. Both print `6765`, the value of `(fib 20)`. The harness accepts these within its numeric tolerance (relative difference below 10⁻⁴) and marks the output as approximate. The book's counts come from a hash table, so their order is arbitrary, and the block is compared as an unordered set of forms.

The second improvement is a cache in front of the store, keyed by the arguments' *implementation types*: the result of dispatching on `(number, symbol)` is reused for every later call with a number and a symbol. Two deliberate deviations from SDF are documented in `runtime/generic.js`. The trie store returns "no handler" when nothing matches, so the default handler runs; SDF's trie signals an error and its default handler is unreachable. And the cache is cleared when a rule is added; SDF's cache keeps answering with handlers chosen before the rule existed. For §3.5 the cache was rebuilt as a tree of `Map`s, one level per argument, keyed by identity, so that any value (a string type name or a tag object) can be a key.

## 6. Automatic differentiation (§3.3)

### 6.1 The mathematics as data

Forward-mode automatic differentiation computes a derivative by evaluating a function on an extended number. If ε is a quantity with ε² = 0, then for a differentiable `f`,

$$f(x + \varepsilon) = f(x) + f'(x)\,\varepsilon .$$

So `derivative(f)(x)` can be computed as: create a new infinitesimal `dx`, evaluate `f(x + dx)` with an arithmetic that knows how to add and multiply such quantities, and extract the coefficient of `dx`.

SDF represents the extended numbers as *differential objects*. A differential is a list of terms; a term has a coefficient and a set of infinitesimal *factors*. Several distinct infinitesimals are needed for nested derivatives (the derivative of a derivative introduces a second one), and the product of two terms with a common factor is zero, which implements ε² = 0 for each infinitesimal separately. The port keeps SDF's representation:

```js
// runtime/automatic-differentiation/differentials.js
// differential:  [sym("differential"), term, term, …]
// term:          [sym("diff-term"), coefficient, [factor, …]]
// factor:        an uninterned symbol from makeNewDx(), e.g. delta-12
```

Arithmetic on differentials is a set of handlers added to the full generic arithmetic. A unary function `f` with derivative `Df` gets the handler that maps `x + x'ε` to `f(x) + Df(x)·x'ε`; a binary function gets the handler that expands along the *maximal factor* of its two arguments, which is SDF's way of handling nested infinitesimals in a fixed order. Because differentials are arrays, and arrays are objects, ordinary JavaScript expressions work on them through the operator hook: `derivative((x) => x ** 3)(2)` is 12 (block 3.3:1), and `derivative((x) => expt(x, 3))(sym("a"))` is `(* 3 (expt a 2))` (3.3:2). Block 3.3:4 finds a root of cos θ − sin θ with Newton's method, using the automatic derivative, and prints `.7853981633974484`, the book's value of π/4.

### 6.2 Assigning handlers to the installed `+`

SDF adds the differential rules with forms like `(assign-handler! + d:+ differential? any-object?)`. The `+` named here is the procedure bound by `install-arithmetic!`, which is an n-ary wrapper around the generic procedure, not the generic procedure. SDF resolves this with *generic procedure extractors*: a registry of functions that, given a procedure, return the procedure it stands for. `assign-handler!` follows the extractors until it reaches a generic procedure.

The port had no such mechanism before §3.3, and needed one. `runtime/generic.js` now has `defineGenericProcedureExtractor(name, extractor)` and `resolveGenericProcedure(x)`, which follows extractors (to a depth of 16) until it reaches a function registered as a generic procedure. `install.js` registers its wrappers under the extractor `"arithmetic-overrides"`, and the AD package's numerical simplifier registers its own wrappers. The metadata lookup used by `defineGenericProcedureHandler` goes through `resolveGenericProcedure`, so a rule added to the installed `add` reaches the generic `+`.

```mermaid
flowchart LR
  ADD["add<br/>(installed binding)"] -->|"extractor: arithmetic-overrides"| SIMP["simplifier wrapper<br/>(numerical-simplifier)"]
  SIMP -->|"extractor: numerical-simplifier"| GP["generic procedure +<br/>(rules: numeric, symbolic,<br/>function, differential)"]
  HOOK["operator hook<br/>a + b with an object"] -.->|"resolveGenericProcedure"| GP
  HOOK -->|"a rule applies: call"| ADD
  style GP fill:#ffe9b3
```

The operator hook had to answer the same question. Under `fullArithmetic`, the procedure bound to `+` is a chain of two wrappers around the generic procedure. To decide whether to decline (§4.2), the hook resolves the generic procedure behind the chain and asks its store for a handler. If one exists, the hook calls the *outermost* wrapper, so the simplifier still runs. The two needs, adding rules and declining calls, are served by one mechanism.

### 6.3 Perturbation confusion: exercise 3.11

Exercise 3.11 asks for a function whose derivative the book's first version of `extract-dx-part` (block 3.3:33) computes wrongly. The bug is known in the literature as *perturbation confusion*; the book's footnote cites Manzyuk et al. for it. The port answers it with a function `s` that shifts another function's argument:

```js
const s = (u) => (f) => (x) => f(x + u);
const Ds0 = derivative(s)(0);      // the derivative of s at 0: the derivative operator
Ds0(Ds0(exp))(1);                  // should be exp''(1) = e
```

`derivative(s)(0)` creates one infinitesimal `dx` and evaluates `s(0 + dx)`, which is a function. The naive extractor turns "extract the `dx` part of a function" into "a function that extracts the `dx` part of its result", so `Ds0` is the operator `f ↦ (x ↦ dx-part of f(x + dx))`. It contains the same `dx` every time it is applied. Applying it twice gives

```text
Ds0(Ds0(exp))(x) = dx-part( dx-part( exp(x + dx + dx) ) )
                 = dx-part( dx-part( eˣ + 2eˣ·dx ) )      since dx·dx = 0
                 = dx-part( 2eˣ )
                 = 0
```

The two applications were meant to use two independent infinitesimals, and the shared `dx` collapses them. The book's corrected version (3.3:34) renames the infinitesimal in the function's result with a fresh one each time the function is called, and gives e. The block runs both versions and asserts the two values:

```text
naive extract-dx-function: exp''(1) = 0; fixed: e
```

The first attempt at this exercise is worth recording, because it failed in an instructive way. Computing `derivative(s)(0)` separately for each application produced correct results with the naive version as well (e, −sin 1, 12 and 1 for the four test functions). Each call to `derivative` creates its own `dx`, so two separate operators cannot confuse their infinitesimals. The bug appears only when one derivative operator, holding one infinitesimal, is applied twice.

### 6.4 Two outputs the book prints differently

Blocks 3.3:30 and 3.3:31 take a mixed second derivative of a literal function `f` and print the result as an expression. The book shows `(((partial 0) ((partial 1) f)) u v)`; the port prints `(((partial 1) ((partial 0) f)) u v)`. The nesting order follows from the order in which infinitesimals are compared: SDF orders factors by creation, the older factor being the greater, and the port keeps a creation serial per factor and compares the same way.

The SDF workbench (an earlier project, imported into the ticket, which extracted every code block and printed output of the book into `sdf.json`) records in its `known.json` the outputs that SDF's software actually produces where the book's text differs. Its entries for 3.3:30 and 3.3:31 are exactly the port's output. The harness therefore reports these blocks as passing with the mark "book erratum". The alternative, reversing the factor order to reproduce the book's text, would make the port disagree with SDF's code.

## 7. User-defined types and the adventure game (§3.5)

### 7.1 Predicates with tags

Section 3.5 makes predicates into types. Each registered predicate gets a *tag*, and tags are ordered by a subset relation: `(set-predicate<=! prime-number? exact-integer?)` declares that every prime number is an exact integer. The relation is transitive, and `predicate<=` answers it.

A predicate's *tagging strategy* determines what its constructor builds and what the predicate accepts:

| Strategy | Used by | Constructor returns | Predicate accepts |
|---|---|---|---|
| never | `register-predicate!` | the data itself | what the data test accepts |
| always | `simple-abstract-predicate` (user types) | a tagged datum `(tag, data)` | tagged data whose tag is ≤ the predicate's tag and whose data passes the test |
| optional | the primitive predicates (`exact-integer?`, …) | the data, or tagged data if the data's own tag is a different tag | either of the above |

The book's demonstration is short, and the port reproduces it exactly:

```js
const isPrimeNumber = simpleAbstractPredicate(sym("prime-number"), slowPrime);   // 3.5:3
const makePrimeNumber = predicateConstructor(isPrimeNumber);                     // 3.5:4
makePrimeNumber(4);                     // ;Ill-formed data for prime-number: 4   (3.5:5)
isExactInteger(makePrimeNumber(2));     // #f                                     (3.5:6)
setPredicateLe(isPrimeNumber, isExactInteger);                                   // 3.5:7
isExactInteger(makePrimeNumber(2));     // #t                                     (3.5:8)
```

The last line is the point of the optional strategy. `isExactInteger` is not a fixed test: it also accepts tagged data whose tag has been declared below its own, so declaring a subset relation after the fact changes what an existing predicate accepts.

The lattice is a set of supersets per tag and a cached transitive test:

```js
// runtime/user-defined-types/predicates.js
function uncachedTagLe(tag1, tag2) {
  if (tag1 === tag2) return true;
  if (genericTagLe(tag1, tag2)) return true;           // bottom <= anything, anything <= top, disjunctions
  for (const superset of tag1.supersets) if (tagLe(superset, tag2)) return true;
  return false;
}
export function setTagLe(tag, superset) {
  if (tagLe(superset, tag)) throw new Error(`Not allowed to create a superset loop: …`);
  if (!tagLe(tag, superset)) tag.supersets.add(superset);
  tagLeCache = new Map();                               // any new edge invalidates every cached answer
}
```

The package keeps tags in its own `WeakMap` from predicate to tag, beside the runtime's predicate registry rather than inside it. A runtime predicate gets a "never" tag the first time the package needs one. This leaves the core runtime and the earlier sections unaffected by the lattice. JavaScript's single number type shows up here: an integral number gets the exact-integer tag and any other number the inexact-real tag, so `2.0` is an exact integer to the port, where MIT Scheme would call it a flonum.

### 7.2 Most-specific and chaining dispatch

With an order on predicates, a generic procedure can prefer the most specific of several applicable rules instead of the newest. SDF's *subsetting* stores collect every applicable rule and sort them with `rule<`: walking the argument positions, the first position where the two rules' predicates differ decides, if one predicate is ≤ the other. The *most-specific* store calls the first handler. The *chaining* store calls the first handler with an extra first argument, a procedure that calls the next handler in the sorted list, which receives the same kind of argument, down to the default handler. A chaining handler can therefore extend the behavior of a more general rule instead of replacing it:

```js
defineGenericProcedureHandler(setUp, matchArgs(isPerson), (superHandler, person) => {
  superHandler(person);                    // what set-up! does for a mobile thing, a thing, …
  setHolder(getBag(person), person);       // and then what is specific to a person
});
```

`rule<` is not a total order: two rules whose predicates are incomparable at their first differing position compare as equal. The order of such rules then depends on the sorting algorithm. MIT Scheme's `sort` is a stable merge sort, and the port implements the same algorithm rather than calling `Array.prototype.sort`, so that the order of incomparable rules is the order SDF would produce.

Both stores are wrapped in the cache of §5, keyed by `get-tag` of each argument. This is sound only when every dispatch predicate's answer depends only on the argument's tag. In the adventure game it does: the dispatch predicates are types, `message?` (any list) and `any-object?`. Predicates that inspect values, such as `bias?` (a real number between 0 and 1), occur only as property predicates, which are never used for dispatch.

The port departs from SDF in one place here. SDF's `generics.scm` ends by making the cached most-specific store the default for every generic procedure created afterwards. In the port all chapters run in one process, in book order, so that assignment would change the dispatch of every later chapter. The package exports the two constructors instead and leaves the runtime's default unchanged.

### 7.3 The adventure game

The section's example is a text adventure set at MIT. Its objects are instances of types built from *properties*:

```js
export const trollHunger = makeProperty(s("hunger"), s("predicate"), isBias);            // 3.5:23
export const isTroll = makeType(s("troll"), [trollHunger]);
setPredicateLe(isTroll, isAutonomousAgent);                                              // 3.5:24
export const makeTroll = typeInstantiator(isTroll);                                      // 3.5:25
export const getHunger = propertyGetter(trollHunger, isTroll);
defineClockHandler(isTroll, eatPeople);                                                  // 3.5:26
```

A type is an abstract predicate whose data is *instance data*, a closure over a list of (property, value) bindings. `typeInstantiator` collects the type's properties and those of all its supertypes, parses a property list such as `make-troll 'name 'grendel 'location place …`, fills in defaults, builds the instance, and calls the chaining generic procedure `set-up!` on it. The type hierarchy is:

```mermaid
graph TD
  object --> screen
  object --> thing
  object --> container
  object --> exit
  thing --> mobile-thing
  mobile-thing --> person
  person --> autonomous-agent
  person --> avatar
  autonomous-agent --> student
  autonomous-agent --> house-master
  autonomous-agent --> troll
  container --> place
  container --> bag
```

Movement is one most-specific generic procedure of four arguments, `generic-move!(thing, from, to, actor)`, with six rules. The choice of rule is the game's logic:

| Rule (thing, from, to, actor) | Meaning | Message it prints |
|---|---|---|
| thing, container, container, person | the default | `blackboard is not movable` |
| mobile-thing, place, bag, person | pick up | `gjs picks up engineering-book` |
| mobile-thing, bag, place, person | drop | `gjs drops sicp` |
| mobile-thing, bag, bag, person | give, take, steal | `lambda-man takes engineering-book from gjs` |
| mobile-thing, place, place, person | refuse | `How do you propose to move … without carrying it?` |
| person, place, place, person | walk through an exit | `gjs leaves via the east exit` |

Taking the blackboard (block 3.5:17) is dispatched on (thing, place, bag, person). Only the default rule applies, because the blackboard is a `thing` but not a `mobile-thing`. Taking the engineering book (3.5:19) matches both the default and the pick-up rule; the pick-up rule sorts first because `mobile-thing ≤ thing` at the first argument position.

A clock drives the characters who are not the player. Each autonomous agent registers with the clock in its `set-up!` handler; every move of the player ends with `tick!`, which calls the chaining procedure `clock-tick!` on every registered agent. An agent moves with a probability given by its restlessness and takes things with a probability given by its acquisitiveness. House masters send students home. Trolls bite people.

### 7.4 The transcript as evidence of evaluation order

The book's transcript in block 3.5:15 shows, after the player enters lobby-7:

```text
alyssa-hacker enters lobby-7
ben-bitdiddle enters lobby-7
registrar enters lobby-7
```

These three moves happened in one tick, so the order is the order of the clock's list. SDF's clock adds things with `lset-adjoin`, which puts a new element at the front, so the most recently registered agent acts first. The people are created by `(append (create-students places) (create-house-masters places) (create-trolls places))`. Read left to right, that would create the trolls last, and the registrar, a troll, would act first. The transcript shows the students acting first, which matches MIT Scheme's actual behavior: it evaluates a combination's operands *right to left*, so the trolls are created first and the students last.

The port reproduces this explicitly:

```js
// runtime/user-defined-types/adventure-world.js
// (append (create-students places) (create-house-masters places) (create-trolls places)),
// operands evaluated right to left
export function createPeople(places) {
  const trolls = createTrolls(places);
  const houseMasters = createHouseMasters(places);
  const students = createStudents(places);
  return [...students, ...houseMasters, ...trolls];
}
```

A unit test checks the clock's resulting order: `lambda-man course-6-frosh alyssa-hacker ben-bitdiddle mr-bigglesworth dr-evil registrar grendel`. The same reasoning fixes the order of exits and vistas that a place lists. Exits are added newest first, so lobby-7, whose exits are created east, west and up in that order, lists `You can exit: up west east`, as in the book.

### 7.5 Testing a random game

The game is random, and the workbench that extracted the book skips the transcript blocks for that reason. Skipping them would leave most of the game untested, because most of a transcript is deterministic. The description of a place, its exits and vistas in their order, the command replies, and the player's own movements depend only on the world's construction and on the player's commands. Randomness enters through the initial placement of the characters and through their choices in each tick.

The port tests the deterministic part. The random source is replaceable (`setRandomSource`), and a seeded generator (`makeSeededRandom`, mulberry32) makes a run reproducible. The harness gained an option for such blocks: `lines`, a predicate on lines of text. Both the book's output and the port's output are reduced to the lines it keeps before they are compared. For the adventure, the predicate drops every line that names another character and the line announcing a death:

```js
const others = /\b(ben-bitdiddle|alyssa-hacker|course-6-frosh|lambda-man|dr-evil|mr-bigglesworth|grendel|registrar)\b/;
const avatarLines = (line) => !others.test(line) && !/earth-shattering/.test(line);
```

The comparison is strict on what remains. If, in the port's run, a student takes the engineering book before the player does, the player's line `gjs picks up engineering-book` is missing and the block fails. A search over seeds 1 to 20,000 (ticket script `scripts/10-adventure-seed-search.js`, 2.1 seconds) found five seeds for which all ten transcript outputs agree on their kept lines: 114, 153, 185, 280 and 575. The example file uses 114. With that seed the player starts in dorm-row (as in the book, which has 1 chance in 17), walks east, east, up, up, down, down, and every place description, command reply and movement line matches the book. The lines that differ are those about the other characters: in the port's run lambda-man and mr-bigglesworth are in dorm-row at the start, where the book has the registrar.

Two further checks cover what the seed does not. A unit test builds the world with a different seed and checks facts that no seed can change (the 17 starting places, the clock order, the exits of lobby-7 and student-street, the type relations, the dispatch of `generic-move!`, and death and arrival in heaven). And a stress run of 300 seeds, each with 40 ticks and a series of commands, completed without an error and produced 17,472 lines of transcript, including every kind of message the game can print.

### 7.6 Module structure

SDF splits the game into three files, `adventure-substrate.scm`, `adventure-objects.scm` and `adventure-world.scm`, which refer to each other's definitions freely, since Scheme resolves global names at call time. ES modules resolve imports at link time but evaluate module bodies in dependency order, and a `const` that is read before its module has been evaluated throws a `ReferenceError`. The substrate's top level defines types such as `isObject` that the objects module's top level uses. If the substrate imported the objects module, an entry point that imported the substrate first would evaluate the objects module first, before `isObject` existed.

The port therefore makes the substrate import nothing from the other two. The three messaging procedures that need the other files (`narrate!` needs `person?` and `get-location`, and `announce!` needs the world's list of places) moved to `adventure-objects.js`. The remaining cycle, between objects and world, is harmless, because neither module touches the other's bindings at its top level, only inside functions.

## 8. How the port is tested

### 8.1 The golden harness

Every example file exports an array of blocks, one per book block, in book order:

```js
export const blocks = [
  block("3.5:1", () => [isPredicate(isExactInteger)]),       // one value per output in the book
  block("3.5:7", () => { setPredicateLe(isPrimeNumber, isExactInteger); }),   // no output
  lib("3.5:29", "runtime/user-defined-types/adventure-substrate.js propertyGetter"),
];
```

`test/golden.js` runs all files under `examples/` in book order (a section's exercises after its main text), prints each value with the MIT-compatible printer, and compares it with the output the book prints for that block, taken from the workbench's `sdf.json`. A `lib` block is code that lives in the runtime; the harness checks that the block exists and counts it as ported. After each section it reports which of the section's code blocks are not yet ported.

The comparison collapses whitespace and then accepts, in order:

1. **exact** equality;
2. **≈**: equal token by token, with numbers within a relative difference of 10⁻⁴, because MIT Scheme printed some floating-point values with a different number of digits;
3. **book erratum**: equality with the workbench's `known.json`, which records what SDF's software prints where the book's text is wrong;
4. **unordered**: for output printed from a hash table, the top-level forms are compared as a sorted list;
5. **lines**: the filtered comparison of §7.5.

Errors the book shows as REPL messages (`;Ill-formed data for prime-number: 4`) are returned with `caught(thunk)`, and printed text followed by a value with `printed(thunk)`. A block for which the book's text says an expression fails uses `mustThrow(thunk, /pattern/)`, which fails if the expression succeeds or fails for another reason.

### 8.2 Results

```text
-- section 3.1: 39/39 code blocks ported
-- section 3.2: 32/34 code blocks ported, 2 skipped (3.2:24 3.2:25)
-- section 3.3: 39/39 code blocks ported
-- section 3.4: 19/19 code blocks ported
-- section 3.5: 43/43 code blocks ported
blocks: 49 ok, 38 def, 88 lib, 2 skip, 0 DIFF, 0 ERR, 0 MISS;
        outputs compared: 69 (1 ≈, 3 book errata, 10 on kept lines)
```

Here `ok` is a block whose outputs matched, `def` a block that ran and has no output to compare, and `lib` a block ported as library code. Alongside the harness, `make test` runs 23 engine tests of the hook (also under AddressSanitizer and UndefinedBehaviorSanitizer at engine milestones) and five unit-test files with 45 tests in total, which cover behavior the book does not print: elementary derivatives, nested and partial derivatives, the hook's declining under the full arithmetic (`"x=" + b` is `"x=b"`), the predicate lattice, the dispatch order and cache size of the subsetting stores, type properties, and the adventure world.

The three book errata are 3.1:32, where the book prints `(* b (+ 4 (cos (+ 3 a)) (sin (+ 3 a))))` with an n-ary `+` that the software does not produce (the port and `known.json` give `(+ (+ 4 …) …)`), and the two partial-derivative blocks of §6.4. The approximate output is the predicate count of 3.4:14.

## 9. Differences from SDF, collected

| Area | SDF | flexjs | Why |
|---|---|---|---|
| Two numbers | `(+ 1 2)` goes to the installed arithmetic | `1 + 2` is always 3; the examples write `add(1, 2)` | numbers take the engine's fast paths and never reach the hook |
| Booleans | `(+ #t #f)` under a boolean arithmetic | `add(true, false)`; `true + false` is 1 | as above |
| Number types | exact integers, rationals, flonums, complex | one number type; no exact rationals or complex numbers | JavaScript |
| Equality | `=` can be part of an arithmetic | `==` and `!=` are never hooked | identity is decided inline; hooking it would change every library |
| Trie store | no match signals an error | no match runs the default handler | the default handler should be reachable |
| Cache | keeps answers chosen before a rule was added | cleared when a rule is added | a new rule should take effect |
| Default dispatch store | §3.5 makes it most-specific for everything defined later | unchanged; the two constructors are exported | all chapters share one process |
| `get-tag` | a cached most-specific procedure | a simple store | the cache key would be computed by calling `get-tag` itself |
| Applying a vector | MIT apply hooks | `applicableVector`, a function whose prototype is `Vector.prototype` | JavaScript can only call functions |
| Random game | `random` | a replaceable source, seeded in the examples | reproducible transcripts |

## 10. What the chapter shows about JavaScript as a host for SDF

The port needed one engine change, and that change is small: one function called from five slow paths, a module with two functions and a symbol, and a decision about which operators to leave alone. Everything else in chapter 3 is plain JavaScript. Live ES module bindings serve as rebindable global names, `WeakMap`s carry the metadata that SDF attaches to procedures and predicates, arrays of `Sym` objects serve as symbolic expressions, and closures serve as instance data.

The cost appears at the boundary between objects and primitive values. A value is in an installed arithmetic's reach only if it is an object, and the library code that runs while arbitrary arithmetics are installed must never apply a JavaScript operator to an object it does not mean to send to the arithmetic. The runtime follows three rules, recorded in `flexjs/README.md`. Library code builds strings with template literals or `String(x)`, never with `+` on a possibly symbolic value. It imports the runtime with relative specifiers, because QuickJS identifies modules by resolved path and a second path to the same file would load a second `Sym` class. And it imports operator bindings statically: `const { add } = await import(…)` copies the binding's current value into a constant, which a later `installArithmetic` does not change.

The extractor mechanism of §6.2 is an instance of a general point. Wherever SDF passes a wrapped procedure where a generic procedure is expected, the port needs an explicit map from wrapper to wrapped. In Scheme the map exists because MIT Scheme's procedures are records that can carry it. In JavaScript the map has to be maintained by whoever creates the wrapper.

## 11. Open questions and next steps

- **Dispatch cost in the hook.** When a rule applies to a generic operation, the hook dispatches once to decide and once more inside the call. Calling the handler found by the first dispatch through the wrapper chain would remove the second; this is listed as a loose end in the ticket.
- **The `genericArith!` macro** proposed in the ticket's design (a syntax-level shorthand using the macro QuickJS fork) is not written. Nothing in chapter 3 required it.
- **Exercises without code blocks** (exercise 3.14 on dispatch statistics, and exercises 3.18–3.22, which extend the adventure game) are not answered.
- **Next chapters.** Chapter 2 (combinators, regular expressions, wrappers, abstracting a domain) is next, then Appendix B, then chapter 4 (pattern matching, unification and graph matching). Chapter 5 needs the fjs interpreter, because its subject is building evaluators, and chapters 6 (layered data) and 7 (propagation) follow.

## 12. Important project files

- Engine patch: `/home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs/flexjs/engine/patches/01-operator-hook.patch`
- Arithmetic installation and the hook: `flexjs/runtime/install.js`
- Generic procedures, stores, extractors: `flexjs/runtime/generic.js`
- Automatic differentiation: `flexjs/runtime/automatic-differentiation/`
- User-defined types and the adventure: `flexjs/runtime/user-defined-types/`
- Chapter 3 examples: `flexjs/examples/ch3/`
- Golden harness: `flexjs/test/golden.js`, `flexjs/test/blocks.js`
- Ticket, design guide and implementation diary: `ttmp/2026/12/05/SDF-QJS-001--software-design-for-flexibility-examples-on-a-flexible-javascript-interpreter-quickjs/` (diary: `log/01-diary.md`, steps 7–12 cover this chapter)
