---
title: "flexjs, chapter 5: evaluators for JavaScript, written in JavaScript"
aliases:
  - flexjs chapter 5 report
  - SDF chapter 5 in JavaScript
  - SDF-QJS-001 report 5
  - fjs
tags: [project, javascript, quickjs, scheme, sdf, interpreters, continuations, amb, lazy-evaluation]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs
ticket: SDF-QJS-001
branch: sdf-qjs-001-flexjs
source_revision: 92ddfc9
---

# flexjs, chapter 5: evaluators for JavaScript, written in JavaScript

*Software Design for Flexibility* (SDF), by Chris Hanson and Gerald Jay Sussman, is a book about programs whose behavior can be extended without rewriting them. Its code is MIT Scheme. **flexjs** runs the book's examples in JavaScript on QuickJS. Earlier reports cover [[PROJECT REPORT - flexjs - Chapter 2 - Combinators, Regular Expressions, Wrappers and a Rule-Interpreted Board Game in JavaScript - A Technical Deep Dive|chapter 2]], [[PROJECT REPORT - flexjs - Chapter 3 - Combining Arithmetics, Generic Procedures, Automatic Differentiation and User-Defined Types on a Reprogrammable QuickJS - A Technical Deep Dive|chapter 3]] and [[PROJECT REPORT - flexjs - Chapter 4 - Pattern Matching, Term Rewriting, Unification and Graph Matching in JavaScript - A Technical Deep Dive|chapter 4]].

Chapter 5, "Evaluation", makes the interpreter itself the thing that is extended. It writes an interpreter for Scheme in Scheme whose central procedures, `eval` and `apply`, are generic procedures, so a new kind of expression or a new kind of procedure is one more handler. It then extends that interpreter four times: with parameters whose arguments are evaluated only when needed (§5.2), with a translation step that examines each expression once instead of every time it runs (§5.3), with `amb`, an operator that chooses among alternatives and backs up when a later computation fails (§5.4), and with first-class continuations, on which `amb` can be rebuilt as a library (§5.5).

A port of this chapter cannot be a port of the Scheme interpreter: an interpreter for Scheme running on JavaScript would show nothing about JavaScript. flexjs instead builds **fjs**, a family of interpreters for JavaScript, written in JavaScript, with the book's structure. Programs are read into syntax trees by a new engine module, `qjs:ast`. Each interpreter is a set of generic procedures over the node types of those trees. All four extensions of the chapter exist for JavaScript programs.

127 of the chapter's 133 code blocks are ported, including those of eleven exercises. The 41 outputs the book prints for them all agree exactly. Six blocks are skipped: an exercise that asks for an infix parser (JavaScript is already infix), four blocks that propose parameter syntax with elided bodies, and one that prints a macro expansion in Scheme notation.

> [!summary]
> - **JavaScript reads its own code as data through `qjs:ast`.** An engine patch of 60 added lines exposes the parser and code generator that the modified QuickJS already carries for its macros. `parseExpression("a * b + 1")` returns an ESTree tree; `generate(tree)` returns source text.
> - **The interpreters dispatch on ESTree node types, and operators are bindings.** `a + b` applies whatever `"+"` is bound to. By default that is the host's `+`, which reaches chapter 3's arithmetics through the operator hook, so symbolic arithmetic works inside interpreted code.
> - **`amb` and `callcc` run on an evaluator in continuation-passing style with a trampoline.** JavaScript has neither first-class continuations nor proper tail calls; an interpreter that holds the rest of the computation as a procedure has both, for the programs it runs.
> - **The book's search statistics are reproduced exactly.** The breadth-first Pythagorean search tests 246 triples and fails 282 times; the depth-first one tests 156 and fails 182. Getting there required giving `let` and `const` a new frame per binding, as Scheme's `let` has.

## 1. What chapter 5 asks of a host language

The chapter's interpreter needs three things from the language it is written in.

The first is a way to treat programs as data. A Scheme program is a list, so a Scheme interpreter in Scheme reads its input with `read` and takes it apart with `car` and `cdr`. `(if? exp)` is `(eq? (car exp) 'if)`. Nothing comparable is built into JavaScript. Its programs are text, and the engine's parser does not hand its result to user code.

The second is first-class continuations. §5.5 uses MIT Scheme's `call/cc`, which gives a program a procedure that, when called, abandons whatever is running and returns a value from the point where it was captured, as many times as it is called. JavaScript has nothing that returns twice. Generators and `async` functions can suspend a computation, but they resume it once, and they are visible in the function's own syntax.

The third is proper tail calls. The interpreters of §5.4 and §5.5 are written in continuation-passing style: every step ends by calling the procedure that performs the rest of the computation. In Scheme those calls do not grow the stack. In QuickJS each one is a host call, and a long computation would exhaust the stack.

flexjs provides the first with an engine module and the second and third inside the interpreters. The layering is:

```mermaid
flowchart TD
  E["QuickJS + patches<br/>01 operator hook (chapter 3)<br/>02 qjs:ast"] --> R["runtime/ (L1)<br/>symbols, generic procedures,<br/>arithmetics, printer"]
  E --> F["fjs/ (L2)<br/>syntax, environments,<br/>eval-apply, analyze, cps,<br/>amb, callcc, ambsch"]
  R --> F
  F --> X["examples/ch5/<br/>the book's blocks as<br/>interpreted JavaScript"]
  style F fill:#e8f0ff
```

The interpreters are written in ordinary JavaScript and use the runtime of the earlier chapters: `Sym` for symbols, `registerPredicate` and `simpleGenericProcedure` for dispatch, `write` for printing in Scheme notation. The examples are JavaScript programs given to the interpreters as strings.

## 2. Reading JavaScript as data: the `qjs:ast` module

The QuickJS used by flexjs is a fork with a macro system. Its macros transform syntax trees, so it already contains a parser that produces trees in the ESTree format (Acorn) and a printer that turns them back into source text (astring), bundled as compiled bytecode in `macro_ast.c`. Ordinary code could not reach them. Engine patch 02 adds a native module that can:

```js
import { parse, parseExpression, parseProgram, generate } from "qjs:ast";

parseExpression("a * b + 1");
// { type: "BinaryExpression", operator: "+",
//   left:  { type: "BinaryExpression", operator: "*",
//            left: { type: "Identifier", name: "a" },
//            right: { type: "Identifier", name: "b" } },
//   right: { type: "Literal", value: 1 } }

generate(parseExpression("a * b + 1"));   // "a * b + 1"
```

The module's C part registers four exports. Its JavaScript part is a small closure that loads the bundle the first time one of the functions is called, so a program pays for the parser only when it parses. The parser reads scripts in the current ECMAScript grammar (logical assignment, optional chaining, private class fields, numeric separators all parse) and accepts `return` outside a function, which lets a REPL form be any statement. `engine/tests/ast-module.test.js` checks the four functions, a round trip, a syntax error, and the shape of a default parameter, which §5.2 relies on.

With trees available, SDF's syntax procedures become questions about node types. The correspondence is direct:

| SDF predicate | ESTree node | fjs |
|---|---|---|
| `self-evaluating?` | `Literal` | `nodeType("Literal")` |
| `variable?` | `Identifier` | `nodeType("Identifier")` |
| `lambda?` | `ArrowFunctionExpression`, `FunctionExpression` | `isLambda` |
| `if?`, `cond?` | `IfStatement` (with `else if` chains), `ConditionalExpression` | `nodeType(...)` |
| `begin?`, `let?` | `BlockStatement`, `Program` with `VariableDeclaration`s | `nodeType(...)` |
| `definition?` | `VariableDeclaration`, `FunctionDeclaration` | `declarationNames` |
| `assignment?` | `AssignmentExpression` with `=` and an identifier target | `isVariableAssignment` |
| `application?` | `CallExpression`, `BinaryExpression`, `UnaryExpression` | `isApplication` |
| `quoted?` | none | `sym("x")`, arrays, `read("(a (b . c))")` |

`nodeType(type)` returns a registered predicate, one per type, so it can be used in `matchArgs` like any other predicate of the runtime. JavaScript has no quotation, so SDF's `quote` has no node; programs build symbols with `sym` and quoted lists with array literals or with `read`, which is chapter 4's Scheme reader made available as a primitive.

The last row of the `application?` line is the decision that shapes the rest of the port.

## 3. The generic eval/apply interpreter (§5.1)

### 3.1 Evaluation as a generic procedure

SDF's interpreter is two generic procedures. `g:eval` takes an expression and an environment and has one handler per kind of expression. `g:apply` takes a procedure, the *unevaluated* operands, and the calling environment, and has one handler per kind of procedure. Passing operands unevaluated is what lets §5.2 add a kind of procedure that decides for itself when to evaluate them.

fjs keeps both signatures. The default handler of `gEval` treats anything it does not otherwise know as an application, as SDF's does:

```js
function defaultEval(expression, environment) {
  if (isApplication(expression))
    return gApply(gAdvance(gEval(operator(expression), environment)), operands(expression), environment);
  throw new Error(`Unknown expression type ${expression.type}`);
}

export const gEval = simpleGenericProcedure(sym("eval"), 2, defaultEval);

const on = (type, handler) =>
  defineGenericProcedureHandler(gEval, matchArgs(nodeType(type), isEnvironment), handler);

on("Literal", (expression, environment) => expression.value);
on("Identifier", (expression, environment) => environment.lookup(expression.name));
on("IfStatement", evalIf);
on("ConditionalExpression", evalIf);
```

`gAdvance` is the identity until §5.2 gives it handlers. The rest of the evaluator is a handler per node type: lambdas make `CompoundProcedure` objects holding the parameter nodes, the body node and the environment; blocks evaluate their statements in sequence in a new frame; `&&`, `||` and `??` are special forms that evaluate their right operand only when it decides the result. A handful of nodes are evaluated strictly because the examples use them: array literals with spread, member access, `new`, template literals and the comma operator. Q5 of the project's design questions settled the scope: fjs supports the JavaScript the examples use and grows when an example needs more.

Two JavaScript features needed a decision.

**Definitions return the name defined.** SDF's REPL prints a definition's value as the symbol defined, and the book's transcripts show it (`map` in 5.1:36). In fjs, `const x = 1, y = 2;` evaluates to the symbol `y`, and `function map(f, l) {...}` to `map`.

**Return statements.** Scheme procedures return the value of their last expression; JavaScript functions with a block body return what a `return` statement gives them. The direct interpreter implements `return` by throwing a `ReturnSignal` that the application of the enclosing function catches. An arrow function with an expression body returns the expression's value with no signal.

### 3.2 Operators are bindings

In Scheme `+` is a variable bound to a procedure. In JavaScript `+` is syntax. If fjs evaluated `a + b` by computing `a + b` in the host, no interpreted program could change what `+` means, and §5.1's first exercise could not be expressed.

fjs therefore treats a binary or unary operator as an application. `operator(app)` of `a + b` is the identifier `"+"`, of `-x` the identifier `"unary-"`, and the global environment binds those names to host procedures:

```js
export const operatorBindings = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "<": (a, b) => a < b,
  "===": (a, b) => a === b,
  "unary-": (a) => -a,
  "!": (a) => !a,
  // ...
};
```

Two consequences follow. An environment can rebind `"+"`, and the change affects only code evaluated in that environment:

```js
const env = makeGlobalEnvironment();
E.run("function weird() { return 1 + 2; }", env);
env.define("+", (a, b) => a * 10 + b);
E.run("weird()", env);    // 12
E.run("1 + 2");           // 3, in the REPL's own environment
```

And the default binding is the host's `+`, which on this engine consults the operator hook of chapter 3 whenever an operand is an object. An arithmetic installed with `installArithmetic` or `withArithmetic` therefore governs interpreted code too.

Exercise 5.1 (block 5.1:34) asks for an interpreter in which unbound variables evaluate to themselves and arithmetic on them builds expressions: `(+ (* a 3) (* 4 5))` should give `(+ (* a 3) 20)`. In fjs the lookup of an unbound name is a generic procedure, `unboundVariable(name, env)`, whose default handler throws `Unbound variable: name`. The answer adds a handler for environments marked symbolic and installs chapter 3's symbolic arithmetic for the run:

```js
defineGenericProcedureHandler(unboundVariable, matchArgs(isString, isSymbolicEnvironment),
  (name, env) => sym(name));

const symbolicArithmetic = extendArithmetic(symbolicExtender, numericArithmetic);

export function runSymbolic(text) {
  const env = makeSymbolicEnvironment();
  return withArithmetic(symbolicArithmetic, () => run(text, env));
}

runSymbolic("2 * 3 + 4 * 5");   // 26
runSymbolic("a * 3 + 4 * 5");   // (+ (* a 3) 20)
```

`a` evaluates to the symbol `a`. The binding of `"*"` computes `a * 3` in the host; `a` is an object, so the engine calls the operator hook, and the symbolic arithmetic returns the list `(* a 3)`. The same happens one level up for `+`. The handler is restricted to symbolic environments because the book later needs the error: 5.2:20 prints `;Unbound variable: dy`.

### 3.3 Primitives and compound procedures

A host function is a primitive procedure, and all primitives are strict: `gApply`'s handler for them evaluates every operand and calls the function. A `CompoundProcedure` with only plain parameters is applied by evaluating the operands, extending its environment with a frame that binds the parameter names, and evaluating the body there.

The distinction has a visible consequence that the book makes into exercise 5.5 (block 5.1:35). The global environment's `map` is the host's, so

```js
map((x) => x * x, [1, 2, 3])
```

fails with `TypeError: not a function`. The host's `map` receives a `CompoundProcedure`, which is a data structure of the interpreter, not a host function. SDF's interpreter fails the same way for the same reason: the underlying Scheme's `map` cannot apply the interpreter's procedures. Defining `map` in the interpreted language fixes it (5.1:36), and the book's two outputs follow: the definition's value `map`, then `(1 4 9)`.

## 4. Non-strict arguments (§5.2)

### 4.1 Declaring a parameter lazy

§5.2 lets a procedure declare that an argument is not to be evaluated before the call. SDF writes the declaration on the parameter: `(define (unless condition (usual lazy) (exception lazy)) ...)`. The argument is *postponed*: the interpreter packages the operand expression with the calling environment, and evaluates it only when the procedure's body needs the value. `(x lazy memo)` also remembers the value after the first evaluation.

JavaScript's parameter syntax has a place for an annotation that every parser accepts: the default value. fjs reads `x = lazy` and `x = lazyMemo` as SDF's declarations:

```js
function unless(condition, usual = lazy, exception = lazy) {
  return condition ? exception : usual;
}

function fib(n) {
  return unless(n < 2, fib(n - 1) + fib(n - 2), n);
}
```

The parser produces an `AssignmentPattern` node for such a parameter, with `left` the identifier and `right` the identifier `lazy`. The interpreter inspects the pattern and never evaluates `lazy` as a default value. Without the declarations `fib` would never terminate, because `fib(n - 1) + fib(n - 2)` would be evaluated even when `n < 2`.

The machinery is the book's. A compound procedure with any non-strict parameter is a *general* compound procedure, and its `gApply` handler passes each operand through a third generic procedure:

```js
export const gHandleOperand = simpleGenericProcedure(sym("g:handle-operand"), 3,
  (parameter, operand, environment) => gAdvance(gEval(operand, environment)));

defineGenericProcedureHandler(gHandleOperand, matchArgs(isLazyParameter, isNode, isEnvironment),
  (parameter, operand, environment) => postpone(operand, environment));
defineGenericProcedureHandler(gHandleOperand, matchArgs(isLazyMemoParameter, isNode, isEnvironment),
  (parameter, operand, environment) => postponeMemo(operand, environment));
```

`gAdvance`, the identity until now, gets three handlers: a postponed operand is evaluated in its environment; a memoizing one is evaluated and then records its value and drops the expression and environment; an already-advanced one returns the recorded value. Every place that needs an actual value calls `gAdvance`: the test of a conditional, the operator of an application, the operands of a primitive. The unit tests check the difference between the two kinds with an operand that has a side effect: `twice((count = count + 1))` with a `lazyMemo` parameter increments `count` once, and the same call with a `lazy` parameter increments it twice.

### 4.2 Streams

The section's main example builds infinite streams from a pair whose parts are lazy and memoizing. `kons` returns a closure that answers the messages `kar` and `kdr`:

```js
function kons(x = lazyMemo, y = lazyMemo) {
  function thePair(m) {
    if (m === sym("kar")) return x;
    if (m === sym("kdr")) return y;
    return error("Unknown message - kons", m, x, y);
  }
  konsRegistrations.set(thePair, true);
  return thePair;
}

const fibs = kons(0n, kons(1n, addStreams(kdr(fibs), fibs)));
```

`fibs` refers to itself, which works because the second operand of the outer `kons` is not evaluated until something asks for it, and by then `fibs` is defined. The book asks for the 10th and 100th elements and prints `55` and `354224848179261915075`. The second is beyond the 53 bits of a JavaScript number, so the port uses BigInt literals, `0n` and `1n`, for the book's exact integers. The parser returns BigInt literals as `Literal` nodes whose value is a BigInt, and the host's `+` adds them exactly. The book's `(inexact (/ (ref-stream fibs 100) (ref-stream fibs 99)))` becomes `Number(refStream(fibs, 100)) / Number(refStream(fibs, 99))`, `1.618033988749895`.

### 4.3 Exercise 5.8: a stream defined by its own derivative

The exercise solves the differential equation dy/dt = y by Euler's method with streams. `solve` defines `y` as the integral of `dy` and then defines `dy` from `y`:

```js
function solve(f, y0, dt) {
  const y = integral(dy, y0, dt);
  const dy = mapStream(f, y);
  return y;
}
```

`integral` is strict in its integrand, so the call evaluates `dy` before it is defined, and the book prints `;Unbound variable: dy` (5.2:20). fjs prints the same message: its environments are frames that a declaration extends when it runs, so `dy` is not yet in the frame. (A JavaScript engine would raise a different error here, about accessing `dy` before initialization.) The answer, 5.2:21, makes the integrand lazy and memoizing:

```js
function integral(integrand = lazyMemo, initialValue, dt) {
  const int = kons(initialValue, addStreams(scaleStream(integrand, dt), int));
  return int;
}
```

`refStream(solve((x) => x, 1, 0.001), 1000)` then gives `2.716923932235896`, the book's value to the last digit. Each step computes `y * 0.001 + y` in the same order as SDF's `add-streams`, so the floating-point results are identical.

This block exposed a property of the direct interpreter that the book does not mention. The interpreter is recursive: evaluating a call evaluates its body inside the host call that evaluates the call. Forcing the 1000th element of the solution forces the 999th inside it, and so on down, about 1000 nested forcings, each passing through several generic-procedure dispatches. QuickJS limits the JavaScript stack to 1 MB by default. Measured: the 50th element works under that limit and the 100th overflows; limits of 2, 4 and 6 MB still overflow at the 1000th; with the process stack raised by `ulimit -s` and a QuickJS limit of 32 MB, the block passes. The Makefile now runs unit tests and examples as

```make
RUN := ulimit -s 262144 && $(QJS) --stack-size 240M
```

The 1 MB limit therefore holds between 50 and 100 levels, roughly 10 to 20 KB of C stack per level. The book prints the value, so the MIT Scheme session that produced it had room for this depth. The CPS interpreters of §5.4 and §5.5 do not have this problem (§6.2).

## 5. The analyzing interpreter (§5.3)

The direct interpreter examines an expression's syntax every time it evaluates it. The body of `fib` is dispatched on, node by node, on every call. §5.3 separates the two: `analyze` examines an expression once and returns an *execution procedure*, a function of the environment, which does only the work that depends on the environment.

```js
export function xEval(expression, environment) {
  return analyze(expression)(environment);
}

on("Identifier", (expression) => {
  const name = expression.name;
  return (environment) => environment.lookup(name);
});

function analyzeIf(expression) {
  const predicateExec = analyze(expression.test);
  const consequentExec = analyze(expression.consequent);
  const alternativeExec = expression.alternate ? analyze(expression.alternate) : (environment) => undefined;
  return (environment) =>
    xAdvance(predicateExec(environment)) ? consequentExec(environment) : alternativeExec(environment);
}
```

`xAnalyze` is a generic procedure on the node, one handler per type. A lambda's body is analyzed when the lambda is analyzed, so a `CompoundProcedure` built by this interpreter holds an execution procedure, not a syntax tree. `xApply` receives the operands' execution procedures instead of their syntax, and the non-strict machinery of §5.2 carries over: a postponed operand holds an execution procedure and its environment.

`xApply` has to dispatch on "a list of execution procedures". In SDF executors are tagged with metadata. fjs registers each one in a `WeakSet` when `analyze` makes it, and `isExecutors` checks membership, so the predicate costs one lookup per operand and the executors stay ordinary functions.

Exercise 5.12 asks for procedures that take any number of arguments, which Scheme writes `(lambda x ...)` and `(define (ss . x) ...)`. JavaScript writes rest parameters: `(...x) => map(square, x)`. The answer does not edit the interpreter. It adds a handler to `xApply` for compound procedures whose last parameter is a rest parameter, and a handler to `procedureParameterName` for `RestElement` nodes:

```js
defineGenericProcedureHandler(xApply, matchArgs(isNaryCompoundProcedure, isExecutors, isEnvironment),
  (procedure, operandExecs, env) => {
    const required = procedure.params.slice(0, -1);
    if (operandExecs.length < required.length) throw new Error("Wrong number of operands supplied");
    const names = procedure.params.map((p) => procedureParameterName(p));
    const args = required.map((param, i) => xHandleOperand(param, operandExecs[i], env));
    const rest = operandExecs.slice(required.length).map((exec) => xAdvance(exec(env)));
    return executeBody(procedure, procedure.env.extend(names, [...args, rest]));
  });
```

The runtime's simple dispatch store tries the newest handler first, so the new handler takes precedence over the general one for exactly the procedures it covers. `ss(1, 2, 3, 4)` gives the book's `(1 4 9 16)`. This is the chapter's argument in miniature: the interpreter's behavior is extended from outside it, by adding a rule to a generic procedure.

## 6. `amb` in continuation-passing style (§5.4)

### 6.1 Execution procedures with two continuations

§5.4 adds a special form `amb`. `amb(1, 2, 3)` returns 1. If some later part of the computation fails, the computation backs up to the most recent `amb` that has untried alternatives, and that `amb` returns its next value. `amb()` with no alternatives fails. With a helper that fails unless its argument is true, nondeterministic searches read as straight-line code:

```js
function require(p) {
  return !p ? amb() : sym("ok");
}

function anIntegerBetween(low, high) {
  require(low <= high);
  return amb(low, anIntegerBetween(low + 1, high));
}

function aPythagoreanTripleBetween(low, high) {
  const i = anIntegerBetween(low, high);
  const j = anIntegerBetween(i, high);
  const k = anIntegerBetween(j, high);
  require(i * i + j * j === k * k);
  return list(i, j, k);
}
```

To back up, the interpreter must be able to return to an earlier point of the computation after it has moved past it. SDF's way is continuation-passing style. An execution procedure takes the environment and two procedures:

- `succeed(value, fail)` receives the value and continues the computation. Its second argument is the procedure to call to back up from this point.
- `fail()` backs up to the most recent choice.

No execution procedure ever returns a value to its caller. It calls `succeed` or `fail`. Because the rest of the computation is always a procedure in hand, `amb` is short:

```js
export function analyzeAmb(expression) {
  const alternativeExecs = expression.arguments.map((e) => A.analyze(e));
  return (env, succeed, fail) => {
    const loop = (k) =>
      k < alternativeExecs.length
        ? alternativeExecs[k](env, succeed, () => new Bounce(() => loop(k + 1)))
        : fail();
    return loop(0);
  };
}
```

The k-th alternative runs with the original success continuation and a failure continuation that tries alternative k + 1. When all are exhausted, `amb` calls the failure continuation it was given, which belongs to an earlier `amb`. The sequence for `writeLine(list(amb(1, 2), amb(a, b))); amb();` is:

```mermaid
sequenceDiagram
  participant A1 as amb(1, 2)
  participant A2 as amb(a, b)
  participant W as writeLine
  participant F as amb()
  A1->>A2: succeed(1, retry A1 with 2)
  A2->>W: succeed(a, retry A2 with b)
  W->>F: prints (1 a)
  F-->>A2: fail(): try b
  A2->>W: succeed(b, A2 exhausted: fail to A1)
  W->>F: prints (1 b)
  F-->>A1: fail(): try 2
  A1->>A2: succeed(2, A1 exhausted: fail to top level)
  Note over A2,F: (2 a), (2 b), then the top level's fail
```

fjs builds this interpreter with a factory, `makeCpsEvaluator(prefix)`, which returns an evaluator with its own generic procedures (`analyze`, `apply`, `handleOperand`, `advance`) and its own global environment. §5.4's evaluator (`fjs/amb.js`) and §5.5's (`fjs/callcc.js`) are two instances that add different rules. The analyzers are those of §5.3 rewritten in this style. A conditional, for instance, runs the test with a success continuation that chooses the branch, and passes on the failure continuation the test produced:

```js
function analyzeIf(expression) {
  const predicateExec = analyze(expression.test);
  const consequentExec = analyze(expression.consequent);
  const alternativeExec = expression.alternate ? analyze(expression.alternate) : (env, succeed, fail) => succeed(undefined, fail);
  return (env, succeed, fail) =>
    executeStrict(predicateExec, env,
      (predValue, predFail) => (predValue ? consequentExec : alternativeExec)(env, succeed, predFail),
      fail);
}
```

`executeStrict` runs an executor and advances its value (a postponed operand is forced), so the §5.2 extensions survive the change of style.

### 6.2 The trampoline

In this style every step of the computation is a call that never returns until the whole computation ends. A loop of a million interpreted iterations becomes a million nested host calls. Scheme implementations execute such tail calls without growing the stack; QuickJS does not.

fjs uses a trampoline. At three places, the interpreter returns a `Bounce` object holding the next step instead of calling it:

1. after a compound procedure's arguments are evaluated, before its body runs;
2. after a primitive returns, before its value is passed on;
3. when `amb` moves to its next alternative.

```js
export class Bounce {
  constructor(thunk) { this.thunk = thunk; }
}

export function trampoline(result) {
  while (result instanceof Bounce) result = result.thunk();
  return result;
}
```

A `Bounce` returned deep inside nested executors travels back up as the ordinary return value of every executor on the host stack, which is why every call of a continuation in `cps.js` is in tail position (`return succeed(...)`). The driver loop at the top then runs the next step on an empty host stack. fjs has no loop statements; interpreted loops are recursive calls, and every iteration passes through a procedure application, so the host stack never holds more than the nesting of a single expression. The unit tests run `loop(100000, 0)`, an interpreted tail-recursive count, in both CPS evaluators.

One more rule keeps interpreted tail calls from growing the *heap*: an arrow function with an expression body runs its body with the caller's success continuation itself. A function with a block body needs a continuation for its `return` statements, which the application stores on the call frame as `frame.ret`; a `return` looks it up through the frame's parents and calls it.

### 6.3 The amb REPL and the order of operands

SDF's amb interpreter has its own REPL, which prints `;;; Starting a new problem` before each form and `;;; There are no more values of <input>` when the form's last alternative fails. `fjs/amb.js` provides `repl(text)`, which does the same for each top-level statement, and `tryAgain()`, which calls the failure continuation of the last successful form. The book's transcripts omit the "of <input>"; so does the port.

Block 5.4:2 exposed a difference between the two languages:

| Program | Output |
|---|---|
| MIT Scheme: `(list (amb 1 2 3) (amb 'a 'b))` | `(1 a) (2 a) (3 a) (1 b) (2 b) (3 b)` |
| JavaScript: `list(amb(1, 2, 3), amb(a, b))` | `(1 a) (1 b) (2 a) (2 b) (3 a) (3 b)` |

MIT Scheme evaluates a combination's operands right to left, so the letter is chosen first and the number, chosen inside that choice, varies fastest. JavaScript evaluates arguments left to right. The literal port's order is also what the SDF workbench's own run of its interpreter recorded (in `known.json`), and the unit tests check it. To reproduce the book's transcript, the example chooses the letter first in a declaration of its own:

```js
{
  newline();
  const letter = amb(sym("a"), sym("b"));
  writeLine(list(amb(1, 2, 3), letter));
  amb();
}
```

5.4:5, the Pythagorean triples between 1 and 20, prints the book's six triples in the book's order without adjustment, because each choice there is a separate statement.

### 6.4 Exercises 5.18 and 5.19: `ifFail`, and assignments that are undone

Exercise 5.18 asks for `if-fail`, which returns the value of its first expression, or the value of its second if the first fails. In CPS this is one line: the first expression runs with a failure continuation that evaluates the second.

```js
export function analyzeIfFail(expression) {
  const exec = A.analyze(expression.arguments[0]);
  const alternativeExec = A.analyze(expression.arguments[1]);
  return (env, succeed, fail) => exec(env, succeed, () => alternativeExec(env, succeed, fail));
}
```

The book's two cases give `all-odd` and `4`. A Scheme `let` body becomes an immediately called arrow function: `ifFail((() => { const x = amb(1, 3, 5); require(isEven(x)); return x; })(), sym("all-odd"))`.

Exercise 5.19 contrasts two kinds of assignment. `x = v` is permanent, as SDF's `set!` is. `maybeSet(x, v)` is undone when the computation backs up through it: its success continuation receives a failure continuation that restores the old value before failing further. The exercise collects the prime-sum pairs of two lists with each:

| Assignment | `pairs` when the search is exhausted |
|---|---|
| `pairs = cons(p, pairs)` | `((8 35) (3 110) (3 20))` |
| `maybeSet(pairs, cons(p, pairs))` | `()` |

The book prints no outputs for this block; the unit tests check both.

## 7. First-class continuations (§5.5)

### 7.1 `callcc` in an interpreter that already holds its continuations

§5.5 explains continuations with MIT Scheme's `call/cc`. `(call/cc f)` calls `f` with a procedure `k`; calling `k` with a value abandons the computation in progress and returns that value from the `call/cc` expression. A JavaScript program cannot do this to itself. A program interpreted by a CPS evaluator can, because the evaluator always holds "the rest of the computation from here" as the success continuation. Capturing it is passing it to `f`.

`fjs/callcc.js` is the second instance of `makeCpsEvaluator`. It adds a class of *control primitives*, procedures that receive their continuation, and defines `callcc` as one:

```js
export class Continuation {
  constructor(succeed, dynamicState) {
    this.succeed = succeed;
    this.dynamicState = dynamicState;
  }
}

const callcc = new ControlPrimitive("call-with-current-continuation",
  ([f], env, succeed, fail) => C.applyValues(f, [new Continuation(succeed, C.dynamicState)], env, succeed, fail));

defineGenericProcedureHandler(C.apply,
  matchArgs(isContinuation, C.isExecutors, isEnvironment, isSuccess, isFailure),
  (k, operandExecs, env, succeed, fail) =>
    C.executeOperands(C.executeStrict, operandExecs, env, (args, fail2) => {
      C.dynamicState = k.dynamicState;
      return new Bounce(() => k.succeed(args[0], fail2));
    }, fail));
```

Applying a `Continuation` evaluates its argument and calls the stored success continuation with it. The `succeed` of the application, which is the rest of the computation at the point of the call, is dropped.

With these, the book's first examples run as written. In

```js
foo = 1 + callcc((k) => k(2 * 3)) + 8 / 2;
```

the continuation `k` is "add 1 to this value, then add 8 / 2, then assign the sum to `foo`", and `foo` becomes `11` (5.5:4). If `k` is saved in `bar` and called later as `bar(-2)`, the assignment runs again with `-2`, and `foo` becomes `3` (5.5:5). Escaping from a loop works through the interpreted `forEach`:

```js
callcc((exit) => {
  forEach((x) => {
    if (x < 0) exit(x);
  }, [54, 0, 37, -3, 245, -19]);
  return exit(true);
})
```

returns `-3` (5.5:6). `forEach` and `map` are defined in an interpreted prelude for both CPS evaluators. The host's versions cannot call an interpreted procedure at all (§3.3), and even a host function that could would run its loop on the host stack, which a continuation call abandons without unwinding. The re-entry in `foo`'s example also depends on how operands are collected. `executeOperands` builds a new array at each step (`[...values, value]`), so a continuation captured while evaluating the second operand of `+` owns the first operand's value and sees it unchanged each time it is called.

### 7.2 The REPL's continuation

Blocks 5.5:10–5.5:15 call continuations from REPL forms other than the one that captured them. The function

```js
let theContinuation = false;

function test() {
  let i = 0;
  callcc((k) => {
    theContinuation = k;
  });
  i = i + 1;
  return i;
}
```

saves the continuation of its `callcc`, which is "increment this call's `i` and return it to whoever called `test`". The book's transcript is:

| Form | Value | Why |
|---|---|---|
| `test()` | `1` | the first call |
| `theContinuation(sym("OK"))` | `2` | re-enters the first call's frame; its `i` was 1 |
| `theContinuation(sym("OK"))` | `3` | the same frame again |
| `const anotherContinuation = theContinuation; test()` | `1` | a second call, a new frame, a new saved continuation |
| `theContinuation(sym("OK"))` | `2` | the second call's frame |
| `anotherContinuation(sym("OK"))` | `4` | the first call's frame; its `i` was 3 |

The returned values show where `test`'s return goes. The first call was made by an earlier REPL form, yet re-entering it in a later form makes the later form print the value. In MIT Scheme every top-level form's continuation ends in "print the value and read the next form", so returning to an old form's continuation returns to the REPL, which then reads the form after the current one.

fjs reproduces this by giving every top-level form of an evaluator the same success continuation, which stores the value in one register. `evalForm` clears the register, runs the form on the trampoline, and returns whatever the register holds. A continuation from an earlier form ends by storing into that same register, so its value becomes the current form's value. 5.5:15 shows the same mechanism with a value that is not printed by the re-entered code: `theContinuation(4)` re-runs `sum = 2 + ...; sym("ok")`, so the form prints `ok` and the next form, `sum`, prints `6`.

### 7.3 Parameters and the dynamic state

The amb library of §5.5 uses *parameters*, MIT Scheme's dynamically bound variables. `(parameterize ((p v)) thunk)` calls `thunk` with `p` bound to `v` and restores the old binding when `thunk` returns. The library binds three of them and leaves through a continuation captured outside the binding:

```js
function withDepthFirstSchedule(problemThunk) {
  return callcc((k) =>
    parameterize(
      [[addToSearchSchedule, addToDepthFirstSearchSchedule], [searchSchedule, emptySearchSchedule()], [topLevel, k]],
      problemThunk,
    ),
  );
}
```

The runtime's `parameterize` from Appendix B restores bindings with a host `try`/`finally`. That cannot work here. A CPS computation never unwinds the host stack, so nothing runs when the search exits through `k`, and the `finally` of a host frame would run when the trampoline returns, not when the interpreted thunk does.

fjs treats parameter bindings as part of the continuation. The evaluator holds a *dynamic state*, a linked list of `{ parameter, value, next }`. A parameter's value is the first binding for it in that list, or its default. `parameterize` pushes bindings and wraps its success continuation so that a normal return restores the previous state. Each `Continuation` records the state at the moment of capture, and calling it reinstates that state. Leaving through `k` therefore restores the bindings outside the search, and re-entering a continuation captured inside the search sees the search's bindings again. The unit tests check both directions. This is MIT's dynamic state without `dynamic-wind`'s entry and exit procedures, which the chapter does not use.

### 7.4 `amb` as a library

With continuations available, §5.5 rebuilds `amb` as ordinary code. A syntax rule rewrites each `amb` form into a call of `amb-list` with a list of thunks:

```js
amb(e1, e2, e3)   →   ambList([() => e1, () => e2, () => e3])
```

fjs performs this rewrite as an `xAnalyze` handler on calls named `amb`, building the new nodes directly; `syntax("amb(a, b, c)")` prints the expansion as `ambList([() => a, () => b, () => c])`. The book's 5.5:18 prints the expansion in Scheme notation and is the one block of the section that is skipped.

`ambList` is SDF's `amb-list` in JavaScript. The library, `fjs/ambsch.js`, is a string of JavaScript source that `callcc.js` evaluates in its global environment, as SDF loads `ambsch.scm`:

```js
function ambList(alternatives) {
  if (isNull(alternatives)) numberOfCallsToFail = numberOfCallsToFail + 1;
  return callcc((k) => {
    addToSearchSchedule()(map((alternative) => () => withinContinuation(k, alternative), alternatives));
    return yield();
  });
}

function yield() {
  return searchSchedule().length === 0
    ? topLevel()(sym("no-more-alternatives"))
    : searchSchedule().shift()();
}
```

Each alternative becomes a thunk that, when run, evaluates the alternative and returns its value *to `k`*, the continuation of the `amb` expression. `withinContinuation(k, thunk)` is a control primitive that applies the thunk with `k`'s success continuation and `k`'s dynamic state. The thunks go into a search schedule, an array used as a deque; `yield` runs the next one or, when there are none, calls the top-level continuation with `no-more-alternatives`. (`yield` is an ordinary identifier in non-strict scripts, so the library keeps the book's name.)

The schedule decides the order of the search. Depth-first pushes a choice's alternatives at the front, in order; breadth-first appends them at the end:

```js
function addToDepthFirstSearchSchedule(alternatives) {
  forEach((alternative) => searchSchedule().unshift(alternative), alternatives.slice().reverse());
}

function addToBreadthFirstSearchSchedule(alternatives) {
  forEach((alternative) => searchSchedule().push(alternative), alternatives);
}
```

The book's demonstration (5.5:24) prints both orders:

```js
const searchOrderDemo = () => {
  const x = amb(1, 2);
  pp(list(x));
  const y = amb(sym("a"), sym("b"));
  pp(list(x, y));
  return amb();
};
```

| Schedule | Output |
|---|---|
| `withDepthFirstSchedule(searchOrderDemo)` | `(1) (1 a) (1 b) (2) (2 a) (2 b) no-more-alternatives` |
| `withBreadthFirstSchedule(searchOrderDemo)` | `(1) (2) (1 a) (1 b) (2 a) (2 b) no-more-alternatives` |

### 7.5 What `let` contributes: one frame per binding

The first run of this demonstration on `callcc.js` printed the depth-first order correctly and the breadth-first order wrongly:

```text
(1) (2) (2 a) (2 b) (2 a) (2 b) no-more-alternatives
```

The cause was the binding construct. In the first version, `const x = amb(1, 2)` defined `x` in the frame of the call to `searchOrderDemo`, the same frame on every entry. Breadth-first search interleaves the branches: it runs the `x = 1` branch to its next choice, then the `x = 2` branch, then returns to the `x = 1` branch to choose `y`. Both branches are continuations of the same `const`, so both wrote the same frame, and when the first branch resumed, `x` was 2.

The book's program is `(let ((x (amb 1 2))) ...)`. A Scheme `let` is the application of a lambda, `((lambda (x) ...) (amb 1 2))`, so each value returned to the continuation of `(amb 1 2)` is bound in a new frame created by that application. Branches cannot see each other's `x`.

JavaScript's block scoping creates one environment record per entry into the block, and nothing in the language defines what should happen when a continuation returns into the middle of a block twice. fjs now gives `let` and `const` Scheme's semantics in the CPS evaluators. A declaration inside a block binds its name in a new frame, and the statements after it run in that frame. The sequence executor passes the new environment along as an optional third argument of the success continuation:

```js
function analyzeSequence(statements) {
  const execs = statements.map((s) => analyze(s));
  if (execs.length === 0) return (env, succeed, fail) => succeed(undefined, fail);
  return execs.reduceRight((exec2, exec1) => (env, succeed, fail) =>
    exec1(env, (value, fail1, nextEnv) => exec2(nextEnv ?? env, succeed, fail1), fail));
}
```

`var` declarations and top-level declarations still define in place, so REPL forms build up the global environment as before. Function declarations also define in place, so that functions in one block can call each other. The rule costs one JavaScript behavior: a function declared before a `const` in the same block does not see that name. The direct and analyzing interpreters, which have no continuations, keep JavaScript's rule.

The same defect had hidden in the metered search of exercise 5.22. Before the change, the breadth-first search found no triple at all and reported `286` triples tested and `364` calls to fail. After it, the numbers are the book's.

### 7.6 Exercise 5.22: breadth versus depth, metered

The exercise counts the work each schedule does to find the first Pythagorean triple with sides between 10 and 20. `ambList` increments `numberOfCallsToFail` each time it is called with no alternatives, and `aPythagoreanTripleBetween` increments `triplesTested` after choosing `k`:

```js
{
  initAmb(); // to reset failure counter
  triplesTested = 0;
  withBreadthFirstSchedule(() => pp(aPythagoreanTripleBetween(10, 20)));
}
```

| Schedule | Triple found | `triplesTested` | `numberOfCallsToFail` |
|---|---|---|---|
| breadth-first (5.5:30) | `(12 16 20)` | 246 | 282 |
| depth-first (5.5:31) | `(12 16 20)` | 156 | 182 |

These counts are a sensitive check. They depend on the order in which each schedule visits the search tree, on `require` calling `amb()` exactly when its argument is false, and on `anIntegerBetween` failing once more when `low` exceeds `high`. Any difference in the interpreter's evaluation order or in the library's bookkeeping changes them.

5.5:32 asks why the depth-first search with no upper bound, `aPythagoreanTripleFrom(10)`, never returns: the innermost generator, the one for `k`, counts upward forever and the search never revisits `i` or `j`. The port defines the procedures and does not start that search. The unit tests run the unbounded search breadth-first from 3, which returns `(3 4 5)`.

Exercise 5.25's `maybe-set!` is a syntax rule over `effect-wrapper`, which schedules an undo action at the front of the search schedule before performing an assignment. fjs expands `maybeSet(x, v)` to

```js
(($oldValue) => effectWrapper(() => { x = v; }, () => { x = $oldValue; }))(x)
```

and the unit test shows each assignment undone before the next alternative: a depth-first search over `amb(1, 2, 3)` that does `maybeSet(count, count + x)` prints `(1 1) (2 2) (3 3)`, and `count` is 0 afterwards.

### 7.7 Exercise 5.21: a non-local exit from a tree walk

The snark hunt walks a tree of pairs and returns `true` as soon as it meets the symbol `snark`, without finishing the walk:

```js
function snarkHunt(tree) {
  return callcc((found) => {
    function hunt(x) {
      if (x === sym("snark")) found(true);
      else if (isPair(x)) {
        hunt(car(x));
        hunt(cdr(x));
      }
    }
    hunt(tree);
    return false;
  });
}

snarkHunt(read('(((a b c) d (e f)) g (((snark . "oops") h) (i . j)))'))   // #t
```

The tree contains dotted pairs, so it is written in Scheme notation and read with `read`. Symbols are interned, so `===` compares them.

## 8. How the chapter is checked

The golden harness (`test/golden.js`) runs every example block and compares each returned value, printed with `write`, against the output the book prints, after collapsing whitespace. For chapter 5:

| Section | Code blocks (exercise blocks included) | Ported | Outputs compared | Result |
|---|---|---|---|---|
| §5.1 eval/apply | 37 | 36 (5.1:37 skipped) | 4, all from exercises 5.1 and 5.5 | all exact |
| §5.2 non-strict arguments | 26 | 22 (5.2:23–26 skipped) | 3, plus 2 from exercise 5.8 | all exact |
| §5.3 analysis | 23 | 23 | 1, from exercise 5.12 | exact |
| §5.4 `amb` | 16 | 16 | 2, plus 2 from exercise 5.18 | all exact |
| §5.5 continuations | 31 | 30 (5.5:18 skipped) | 20, plus 7 from exercises 5.21 and 5.22 | all exact |

Most of §5.1–5.3's blocks are the interpreter's own code. Those are listed as library blocks with their location in `fjs/`, and the code is covered by the examples that run on it. The whole repository's run after this chapter is:

```text
blocks: 142 ok, 107 def, 295 lib, 9 skip, 0 DIFF, 0 ERR, 0 MISS; outputs compared: 222 (1 ≈, 3 book errata, 10 on kept lines)
```

The tolerance, errata and kept-line counts all come from chapters 2 and 3; chapter 5 adds no approximations and no errata. `test/unit/ch5.test.js` adds 12 tests for behavior no book output shows: rebinding an operator in one environment, `lazy` versus `lazyMemo`, rest parameters, the left-to-right `amb` order, `tryAgain`, permanent and undoable assignment, 100000 interpreted tail calls in each CPS evaluator, first-negative's third case, escaping from `map` with a continuation, parameters across continuations, the macro expansion, `maybeSet` in the library, the default top level, and the unbounded breadth-first search.

## 9. Differences from SDF, collected

| SDF | flexjs | Reason |
|---|---|---|
| an interpreter for Scheme, reading lists | interpreters for JavaScript, reading ESTree from `qjs:ast` | the point is to reinterpret the host language |
| `+` is a variable | `a + b` applies the binding of `"+"` | makes operators rebindable and reaches the operator hook |
| `(x lazy)`, `(x lazy memo)` | `x = lazy`, `x = lazyMemo` | standard parameter syntax carries the declaration |
| exact integers | BigInt literals (`0n`) | numbers are doubles |
| `quote` | `sym()`, array literals, `read()` | JavaScript has no quotation |
| procedures return their last value | `return`, or an expression-bodied arrow | JavaScript's function bodies |
| `(list (amb ...) (amb ...))` chooses right to left | the example chooses the letter in its own declaration | JavaScript evaluates arguments left to right |
| `;;; There are no more values of <input>` | `;;; There are no more values` | the book's transcripts |
| native `call/cc`, `parameterize` | control primitives in a CPS evaluator; dynamic state captured by continuations | JavaScript has no first-class continuations |
| tail calls are free | a trampoline in the CPS evaluators; a 240 MB stack for the direct one | QuickJS has no proper tail calls |
| `let` makes a frame per binding | `let`/`const` in CPS blocks make a frame per binding | re-entered continuations must not share bindings |
| `amb` macro by `syntax-rules` | an `xAnalyze` handler that rewrites the tree | no macros in interpreted code |
| 5.5:18 prints the expansion | skipped; `syntax()` prints it in JavaScript | the text cannot match |

## 10. What the chapter shows about JavaScript as a host for SDF

Chapters 2–4 ported SDF's ideas onto JavaScript's own evaluation: the operator hook let installed arithmetics change what `+` means, and generic procedures and the matcher were libraries. Chapter 5 could not stay inside the host's evaluation. Its subject is changing evaluation itself, and the two features it relies on, programs as data and first-class continuations, are exactly the two that JavaScript does not offer to user code.

The port supplied them at different layers. Programs as data needed the engine: the parser was already in the binary, and exposing it took one module. Continuations needed an interpreter, because an engine cannot give a program a continuation it has no representation for. An interpreter in continuation-passing style has that representation by construction, and with a trampoline it also supplies the tail calls the style requires. Within fjs, JavaScript programs can do what the book's Scheme programs do: return twice from a call, back up into an earlier choice, bind parameters that continuations carry with them.

The one place where JavaScript's semantics had to be changed, rather than implemented, was the binding construct. A language whose blocks make one environment per entry and a language whose `let` makes one environment per binding behave identically until a continuation returns into a block twice. The breadth-first search found the difference, and the book's statistics confirmed the fix.

## 11. Open questions and next steps

- **Stack use of the direct interpreter.** The 240 MB stack makes 5.2:21 pass but does not address the cause, which is that the direct interpreter nests host calls for nested evaluations. A version of `gEval` that returns bounces for applications would bound it; it would also make the §5.1 interpreter less like the book's.
- **Method binding on member access.** `xs.slice` read by interpreted code returns a bound function, so `xs.slice(1)` works when called later. Each read allocates a new function, and two reads are not `===`.
- **`dynamic-wind`.** Parameters are restored on entry and exit through continuations, but nothing else runs. SDF's examples do not need entry and exit procedures; a program using them would.
- **Chapter 6** (layered data and layered procedures) is next. It returns to the runtime rather than the interpreter, and to the arithmetics of chapter 3.

## 12. Important project files

- Engine: `flexjs/engine/patches/02-ast-module.patch` (`qjs:ast`), `flexjs/engine/tests/ast-module.test.js`.
- The interpreters, `flexjs/fjs/` (1779 lines): `syntax.js`, `rtdata.js`, `global.js`, `eval-apply.js` (§5.1–5.2), `analyze.js` (§5.3), `cps.js` (the CPS evaluator factory and the trampoline), `amb.js` (§5.4), `callcc.js` and `ambsch.js` (§5.5).
- Examples: `flexjs/examples/ch5/5.1-generic-eval-apply.js`, `5.2-non-strict-arguments.js`, `5.3-compiling-to-executors.js`, `5.4-exploratory-behavior.js`, `5.5-continuations.js`, and an exercise file per section.
- Tests: `flexjs/test/unit/ch5.test.js`; the golden harness `flexjs/test/golden.js`; the stack settings in `flexjs/Makefile`.
- Ticket: `ttmp/2026/12/05/SDF-QJS-001--…/log/01-diary.md`, step 16, records the decisions and the failures met while porting.
- Commits: 51c22ff (the port), 703e8b9 (diary).
