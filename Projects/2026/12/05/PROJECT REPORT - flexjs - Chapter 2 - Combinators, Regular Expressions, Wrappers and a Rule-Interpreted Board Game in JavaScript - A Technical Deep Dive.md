---
title: "flexjs, chapter 2: domain-specific languages in JavaScript"
aliases:
  - flexjs chapter 2 report
  - SDF chapter 2 in JavaScript
  - SDF-QJS-001 report 2
tags: [project, javascript, quickjs, scheme, sdf, combinators, regular-expressions, rule-interpreter]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs
ticket: SDF-QJS-001
branch: sdf-qjs-001-flexjs
source_revision: 1e40b27
---

# flexjs, chapter 2: domain-specific languages in JavaScript

*Software Design for Flexibility* (SDF), by Chris Hanson and Gerald Jay Sussman, is a book about writing programs whose behavior can be extended without rewriting them. Its code is MIT Scheme. **flexjs** runs the book's examples in JavaScript, on a QuickJS engine with one modification: JavaScript code can redefine what the arithmetic operators do to objects. A previous report, [[PROJECT REPORT - flexjs - Chapter 3 - Combining Arithmetics, Generic Procedures, Automatic Differentiation and User-Defined Types on a Reprogrammable QuickJS - A Technical Deep Dive|the chapter 3 report]], covers that engine change and the arithmetic machinery built on it.

Chapter 2, "Domain-Specific Languages", needs none of that machinery. Its four sections build small languages out of procedures. The first is a language of function combinators. The second translates a language of regular-expression combinators into POSIX syntax. The third wraps procedures so that they accept and return values in different units of measure. The fourth expresses the rules of checkers as data that a rule interpreter executes. All four run on standard JavaScript. The questions the port had to answer are therefore not about the engine but about the representation of Scheme ideas that JavaScript lacks: multiple return values, procedure arity, apply hooks, exact rationals, and a program built from global redefinitions.

This report explains each section's design as the book presents it, how each was represented in JavaScript, and how the result was checked. All 62 code blocks of the chapter are ported. The 17 outputs the book prints are reproduced exactly. The one section that prints nothing, the checkers game, is checked instead by a differential test: its two implementations generate the same moves on 14,348 positions.

> [!summary]
> - **Combinators need two facts about a procedure that JavaScript hides or lacks.** They need its arity, which the port reads from an arity table or from the procedure's source text. They also need to return several values, which the port represents as a `MultipleValues` object that only `callWithValues` opens.
> - **The regular-expression language is a compiler to strings.** Each combinator returns a fragment of a POSIX Basic Regular Expression. The port matches SDF's output character for character and runs the result with the system's `grep`, as SDF does.
> - **Unit wrappers are procedures that know their inverse.** SDF attaches the inverse with MIT apply hooks; the port uses a `WeakMap`. The book's gas-law calculation through a unit specializer agrees with the book to the last printed digit.
> - **Checkers is implemented twice, and the two must agree.** One version is a monolithic move generator; the other is four rules run by a game-independent interpreter. A seeded test plays 200 random games and compares the two generators at every position.

## 1. What chapter 2 asks of a host language

A domain-specific language in SDF's sense is a set of procedures whose combinations express ideas in one domain. A program in the language is a Scheme expression that calls those procedures. Each section of the chapter builds one such language:

| Section | Language | Its primitives | Its means of combination |
|---|---|---|---|
| §2.1 | function combinators | any procedure | `compose`, `parallel-combine`, `spread-combine`, argument permutation |
| §2.2 | regular expressions | `r:dot`, `r:quote`, `r:char-from` | `r:seq`, `r:alt`, `r:repeat` |
| §2.3 | unit conversions | `inch-to-meter`, `fahrenheit-to-celsius`, … | `unit:*`, `unit:/`, `unit:expt`, `unit-specializer` |
| §2.4 | board-game rules | evolution rules, aggregate rules | the rule interpreter |

A language of this kind is only as good as its closure property: the result of a combination must be usable wherever a primitive is. A composed function must itself be composable. A regular expression built by `r:seq` must be a valid argument to `r:alt`. A product of unit conversions must have an inverse. Most of the design work in the chapter, and most of the porting work, is about preserving that property.

JavaScript supports the basic pattern without help. Functions are values, closures capture their environment, and rest parameters (`...args`) and spread calls (`f(...args)`) give the variadic calls that Scheme's `apply` and dotted parameter lists provide. Where JavaScript falls short is in what a procedure can say about itself and in what it can return. Sections 2 and 3 of this report deal with those two gaps.

The port's code for the chapter is in `flexjs/runtime/`, one package per SDF directory, and the book's blocks are in `flexjs/examples/ch2/`:

```mermaid
graph TD
  subgraph runtime["flexjs/runtime"]
    V["values.js<br/>values, callWithValues"]
    U["utils.js<br/>MIT compose, identity, assert"]
    C["combinators/<br/>function-combinators.js"]
    R["regular-expressions/<br/>regexp.js, tests.txt"]
    W["wrappers/<br/>units.js"]
    D["abstracting-a-domain/<br/>domain, pmove, interpreter,<br/>checkers twice, REPL"]
  end
  subgraph examples["flexjs/examples/ch2"]
    E1["2.1-combinators.js"]
    E2["2.2-regular-expressions.js"]
    E3["2.3-wrappers.js"]
    E4["2.4-abstracting-a-domain.js"]
  end
  C --> V
  C --> U
  W --> U
  D --> U
  E1 --> C
  E2 --> R
  E3 --> W
  E4 --> D
```

## 2. Function combinators (§2.1)

### 2.1 Composition and the problem of arity

The section starts with the smallest combinator, composition:

```scheme
(define (compose f g)
  (lambda args
    (f (apply g args))))
```

In JavaScript this is `(f, g) => (...args) => f(g(...args))`, and the book's first example prints the same thing in both languages:

```js
firstCompose((x) => [foo, x], (x) => [bar, x])(z)   // (foo (bar z))
```

The trouble starts with the next combinators. `spread-combine` takes a combiner `h` and two procedures `f` and `g`, and returns a procedure that gives the first few of its arguments to `f`, the rest to `g`, and both results to `h`. To split the arguments it must know how many `f` takes. That number is the procedure's *arity*. A combinator that builds a new procedure must also announce the new procedure's arity, or the next combinator in a chain cannot split arguments for it. The book's 2.1:9 makes this concrete: the combination of a 2-argument `f` and a 3-argument `g` must itself report arity 5.

SDF solves this in two layers. Procedures created by the combinators are recorded in an arity table with `restrict-arity`. For any other procedure, `get-arity` asks MIT Scheme's `procedure-arity`, which every MIT procedure supports:

```scheme
(define (get-arity proc)
  (or (hash-table-ref/default arity-table proc #f)
      (let ((a (procedure-arity proc)))
        (assert (eqv? (procedure-arity-min a)
                      (procedure-arity-max a)))
        (procedure-arity-min a))))
```

The arity table ports directly: a `WeakMap` from function to number. `procedure-arity` has no complete JavaScript equivalent. A JavaScript function has a `length` property, but the specification defines it as the number of parameters *before the first one with a default value or a rest parameter*. Consequently `(...xs) => xs` and `() => 0` both have length 0, although one takes any number of arguments and the other none.

### 2.2 Reading arity from source text

When `qjs` runs a script, QuickJS keeps each function's source text, and `Function.prototype.toString` returns it verbatim. For built-in functions it returns `function atan2() { [native code] }`. The port uses that text to compute the maximum. `parameterList(f)` scans the first parenthesized list at bracket depth 0, skipping string literals, and splits it at top-level commas. A single unparenthesized arrow parameter (`x => …`) is recognized by a regular expression before the scan:

```js
export function procedureArity(f) {
  const params = parameterList(f);                  // null for a native function
  if (params === null) return { min: f.length, max: f.length };
  const rest = params.length > 0 && params[params.length - 1].startsWith("...");
  return { min: f.length, max: rest ? false : params.length };
}
```

The scan tracks bracket depth so that defaults containing commas or parentheses count as one parameter. It skips string literals so that a `")"` inside a default does not end the list. The unit test includes both cases:

| Function | `procedureArity` |
|---|---|
| `(x, y) => x` | `{ min: 2, max: 2 }` |
| `(y, x = 1) => …` | `{ min: 1, max: 2 }` |
| `(...xs) => xs` | `{ min: 0, max: false }` |
| `(a, b = g(1, [2, 3]), { c, d } = {}, ...e) => a` | `{ min: 1, max: false }` |
| `async (s = ")", t) => s` | `{ min: 0, max: 2 }` |
| `Math.atan2` (native) | `{ min: 2, max: 2 }` |

The result has MIT's shape: a minimum, and a maximum that is `false` when there is none. The book's exercise 2.2 uses exactly the two procedures this distinction is about. MIT's `+` has arity `(0 . #f)` and `atan` has arity `(1 . 2)`, and the exercise's data blocks (2.1:11–12) check that the port reports `{0, false}` for a rest-parameter sum and `{1, 2}` for `(y, x = 1) => Math.atan2(y, x)`. The first version of `procedureArity` used a regular expression that stopped at the first `)` and reported `max = f.length` whenever the function had defaults. It answered the atan case as `{1, 1}` and was replaced by the scanner described here.

The scanner is not a JavaScript parser. A comment or a template-literal substitution inside a parameter list can mislead it, and a native function's maximum is unknown (`Math.max.length` is 2, though it takes any number of arguments). None of the book's procedures hit these cases. A further limit comes from the engine: QuickJS's bytecode compiler `qjsc` strips function source by default (`JS_STRIP_SOURCE`), and a function without source prints in the native form, so `procedureArity` falls back to `f.length` for code compiled that way. A complete solution would ask the engine for the parsed parameter count, which QuickJS records internally, and that would require a second engine patch. It has not been needed, because flexjs runs its examples from source.

### 2.3 Multiple values

The section's second idea is that `parallel-combine` and `spread-combine` are compositions. Each is a combiner `h` applied to the results of a combination of `f` and `g`. The book factors the pattern by letting the inner combination return *two values*, using Scheme's multiple-value return:

```scheme
(define (spread-combine h f g)
  (compose h (spread-apply f g)))

(define (compose f g)
  (define (the-composition . args)
    (call-with-values (lambda () (apply g args))
      f))
  (restrict-arity the-composition (get-arity g)))
```

In Scheme, `(values a b)` returns two values to a continuation that accepts two. Returning several values is not the same as returning a list: a procedure that receives the values gets them as separate arguments, and `(values x)` is just `x`. JavaScript functions return exactly one value. The port therefore represents a multiple-value return as a frozen object, and gives the receiving side the only means of opening it:

```js
export function values(...items) {
  return items.length === 1 ? items[0] : new MultipleValues(items);
}

export function callWithValues(thunk, receiver) {
  return receiver(...valuesList(thunk()));
}

export function valuesList(v) {
  return v instanceof MultipleValues ? v.items.slice() : [v];
}
```

Two properties of this representation matter. First, `values(x)` returns `x` itself, so ordinary single-valued functions pass through `compose` without allocation, and a function written without any knowledge of multiple values composes correctly. Second, a `MultipleValues` object that reaches anything other than `callWithValues` or `valuesList` is one ordinary object. In Scheme, the effect of delivering several values to a continuation not created by `call-with-values` is unspecified (R7RS §6.10); the port defines it as passing the object along. That difference has no observable effect on the book's examples, which always send multiple values into `compose` or `spread-apply`.

With this, the book's generalized `compose` is three lines, and 2.1:17 shows a function `g` that returns two values feeding a two-argument `f`:

```js
export function compose(f, g) {
  return restrictArity(function theComposition(...args) {
    return callWithValues(() => g(...args), f);
  }, getArity(g));
}

compose((a, b) => [foo, a, b], (x) => values([bar, x], [baz, x]))(z)
// (foo (bar z) (baz z))
```

`spreadApply` collects the values of `f` on the first `n` arguments and of `g` on the remaining `m`, and returns all of them as one multiple-value return:

```js
export function spreadApply(f, g) {
  const n = getArity(f), m = getArity(g);
  const t = n + m;
  return restrictArity(function theCombination(...args) {
    assert(args.length === t);
    const fv = valuesList(f(...args.slice(0, n)));
    const gv = valuesList(g(...args.slice(n)));
    return values(...fv, ...gv);
  }, t);
}
```

Block 2.1:18 runs it with procedures that themselves return several values. `spreadCombine(list, (x, y) => values(x, y), (u, v, w) => values(w, v, u))` applied to `a b c d e` prints `(a b e d c)`, as in the book.

### 2.4 Versions that coexist

The book develops `compose`, `parallel-combine` and `spread-combine` by successive redefinition. Each new `define` replaces the previous one, and each example block uses whichever definition is current at that point in the text. A JavaScript module cannot redefine an exported function in place. SDF's own source file faces the same problem in a different form: it keeps every version, under different names. The port follows SDF's file:

| Book block | Book's name at that point | Port (SDF's file name) | What changes |
|---|---|---|---|
| 2.1:1 | `compose` | `firstCompose` | no arity |
| 2.1:3 | `compose` | `secondCompose` | named inner procedure |
| — | — | `simpleCompose` | checks `f` takes one argument, restricts arity |
| 2.1:16 | `compose` | `compose` | passes multiple values |
| 2.1:6 | `parallel-combine` | `firstParallelCombine` | no arity |
| — | — | `simpleParallelCombine`, `parallelApply`, `parallelCombine` | arity check; via `compose` |
| 2.1:9 | `spread-combine` | `simpleSpreadCombine` | arity, assertion |
| 2.1:13, 2.1:18 | `spread-apply` | `spreadApply` | multiple values |
| 2.1:14 | `spread-combine` | `spreadCombine` | `(compose h (spread-apply f g))` |

The two intermediate versions of `spread-combine` in blocks 2.1:7 and 2.1:8 are not in SDF's file at all, so the example file defines them locally. Each block's code is the version the book shows, and the example file's header records the mapping.

### 2.5 Argument combinators

The section ends with combinators that rearrange arguments: `discard-argument` drops the argument at an index, `curry-argument` fixes all arguments but one, and `permute-arguments` reorders them. They port directly; the only SDF helper that needed attention was `make-permutation`, which in Scheme builds a procedure that indexes into a list, and in JavaScript is `(lst) => permspec.map((p) => lst[p])`. The book's three examples print `(foo a b d)`, `(foo a b d c)` and `(foo b c a d)` in both languages.

## 3. Regular expressions (§2.2)

### 3.1 A compiler from combinators to BRE strings

POSIX regular expressions are a compact language with irregular syntax. In a Basic Regular Expression (BRE), `(` is a literal character and `\(` opens a group, while `*` after a character repeats it but `*` at the start of an expression is literal. Inside brackets the rules change again: `]` is literal only in the first position, `^` negates only in the first position, and `-` is literal only at the ends. Writing a BRE by hand means knowing all of these. SDF's §2.2 replaces the syntax with combinators whose meaning is uniform, and compiles them to BRE text:

```js
export function rSeq(...exprs) {
  return "\\(".concat(exprs.join(""), "\\)");
}

export function rQuote(string) {
  return rSeq([...string].map((c) => (charsNeedingQuoting.includes(c) ? "\\".concat(c) : c)).join(""));
}

export function rAlt(...exprs) {
  if (exprs.length === 0) return rSeq();
  return rSeq(exprs[0], ...exprs.slice(1).flatMap((expr) => ["\\|", expr]));
}
```

Every combinator returns a string and every combinator accepts strings, so the language is closed: any result can be an argument. The closure is achieved by wrapping every result in a group, `\(`…`\)`. A group can be followed by `*` or alternated with `\|` without the reader of the expression knowing what is inside it. The cost is redundant nesting, which the book's exercise 2.8 points out with the one output the section prints:

```js
writeString(rSeq(rQuote("a"), rDot(), rQuote("c")))
// \(\(a\).\(c\)\)
```

Note that the port builds strings with `.concat` and template literals rather than `+`. The runtime's rule for library code is that a JavaScript operator is never applied to a value that an installed arithmetic might claim. Chapter 3's symbolic arithmetic, if installed, would otherwise turn a string concatenation into the expression `(+ "\(" …)`. Strings alone never reach the operator hook, so `"a" + "b"` would be safe; the rule is applied uniformly anyway, so that library code is safe regardless of argument types.

### 3.2 Repetition and character classes

`r:repeat` expresses "between `min` and `max` copies" with only sequence and alternation. It writes `min` copies of the expression, then either the expression followed by `*` (no maximum) or `max - min` copies of "the expression or nothing":

```js
export function rRepeat(min, max, expr) {
  return rSeq(
    ...Array(min).fill(expr),
    ...(max === false ? [expr, "*"] : max === min ? [] : Array(max - min).fill(rAlt(expr, ""))),
  );
}

rRepeat(2, false, "x")   // \(xxx*\)
rRepeat(1, 3, "x")       // \(x\(x\|\)\(x\|\)\)
```

Character classes are where BRE syntax is most irregular, and `r:char-from` encodes the rules in `quote-bracketed-contents`: put `]` first if present, then the ordinary members, then `^`, then `-`. One case cannot be handled by reordering. If the set is exactly `{-, ^}`, the rule produces `[^-]`, which is the negated class "anything but a hyphen". SDF special-cases it to `[-^]`, and the port's unit test covers the case along with the general one (`rCharFrom("a]^-b")` → `[]ab^-]`).

### 3.3 Running the result

SDF's `r:grep` does not implement matching. It builds a shell command line, quotes the pattern for the Bourne shell, runs it with MIT's `run-shell-command`, and splits the output into lines. The port does the same through QuickJS's `std.popen`, using the command-line builder of block 2.2:8:

```js
export function rGrep(expr, filename) {
  const port = std.popen(bourneShellGrepCommandString(expr, bourneShellQuoteString(filename)), "r");
  const text = port.readAsString();
  const status = port.close();          // pclose: the wait status
  return status === 0 ? rSplitLines(text) : false;
}
```

Two decisions here differ from a first attempt. The first version used `os.exec` with an `os.pipe` and `block: true`, which waits for `grep` to exit before reading its output. If the output exceeded the pipe's buffer, `grep` would block writing and the parent would block waiting, and neither would proceed. `popen` reads while the child runs. The second decision is to quote the file name as well as the pattern; SDF passes the file name unquoted, which breaks on a name containing a space. Bourne-shell single quoting works for any string without a newline: each `'` becomes `'\''`, which closes the quoted string, emits an escaped quote, and reopens it.

The text's examples refer to a file of test lines that SDF ships, `tests.txt`, and the port runs them against GNU grep 3.11:

| Pattern (SDF) | Lines matched |
|---|---|
| `(r:seq (r:quote "a") (r:dot) (r:quote "c"))` | `abc`, `aac`, `acc`, `zzzaxcqqq` |
| `(r:alt (r:quote "foo") (r:quote "bar") (r:quote "baz"))` | `foo`, `bar`, `foo bar baz quux` |
| `(r:repeat 3 5 (r:alt (r:quote "cat") (r:quote "dog")))`, anchored | `catdogcat`, `catcatdogdog`, `dogdogcatdogdog` |
| `(r:seq (r:char-from "xq") (r:char-from "xq"))` | `zzzaxcqqq` |

The repetition example needs anchoring to mean what the book says. Unanchored, "three to five of cat-or-dog" also matches inside `catcatcatdogdogdog`, which has six. The test anchors after each line's `[NN]. ` prefix and at the end of the line, and then exactly the three lines the book lists match.

## 4. Wrappers (§2.3)

### 4.1 The problem: procedures written in one system of units

The section's example is the ideal gas law, written for SI units:

```js
export const gasConstant = 8.3144621; // J/(K*mol)
export function gasLawVolume(pressure, temperature, amount) {
  return (amount * gasConstant * temperature) / pressure;
}
```

A user with a pressure in pounds per square inch and a temperature in degrees Fahrenheit, who wants a volume in cubic inches, must convert three values on the way in and one on the way out. SDF's answer is a *wrapper*: a procedure that converts the arguments, calls the original, and converts the result. The wrapper should be built from descriptions of the units, not written by hand for each combination.

### 4.2 Conversions that know their inverse

A unit conversion in SDF is a procedure from one unit to another that also carries the procedure for the reverse direction. The wrapper needs the forward direction for arguments and, when a conversion is registered under one pair of units, the reverse for the opposite pair. SDF builds conversions with MIT *apply hooks*: objects that are callable like procedures and have an extra slot, here holding the inverse.

JavaScript functions are objects, so a property would also work. The port uses a `WeakMap` instead, so that the function objects stay ordinary and the map is the only place the relation lives:

```js
const INVERSE = new WeakMap(); // conversion -> its inverse

export function makeUnitConversion(to, from) {
  const toOp = (x) => to(x);
  const fromOp = (x) => from(x);
  INVERSE.set(toOp, fromOp);
  INVERSE.set(fromOp, toOp);
  return toOp;
}

export function unitInvert(unitConversion) {
  guarantee(isUnitConversion, unitConversion, "unit:invert");
  return INVERSE.get(unitConversion);
}
```

`makeUnitConversion` wraps both procedures in fresh functions before recording them. Without the wrapping, passing the same procedure as one half of two different conversions would make the second registration overwrite the first one's inverse. With it, each conversion has two function objects of its own, and `unitInvert(unitInvert(c)) === c` holds for every conversion.

Products and powers of conversions are conversions. `unit:*` composes the forward directions in one order and the inverses in the other, and `unit:expt` multiplies a conversion with itself by repeated squaring:

```js
export function unitMul(u1, u2) {
  return makeUnitConversion(compose(u2, u1), compose(unitInvert(u1), unitInvert(u2)));
}
```

The `compose` here is MIT Scheme's built-in, which takes any number of procedures and applies them right to left. SDF's wrappers code is loaded without the §2.1 combinators, so its `compose` is the built-in, and block 2.3:8 depends on that by composing three procedures. The port has both: `runtime/utils.js` exports MIT's n-ary `compose`, and the combinators package exports the book's binary one.

### 4.3 Exact rationals in a language without them

SDF's Fahrenheit conversion is `(* 5/9 (- f 32))`. In Scheme, `5/9` is an exact rational, so the product is exact and the result for −40 is the integer −40. JavaScript has only binary floating point. Writing `(5 / 9) * (f - 32)` rounds twice: once when `5 / 9` is computed and once for the product. Writing `(5 * (f - 32)) / 9` rounds once, because the product of two small integers is exact, and so returns the floating-point number closest to the exact value.

For the four inputs the book uses (−40, 32, 20 and 80), both forms give the same results: −40, 0, 68 and 299.81666666666666. Across the integers −500 to 500, however, the two-rounding Fahrenheit form is one unit in the last place off for 282 inputs (for f = −496 it returns `-293.33333333333337`, where the nearest double to −2645/9 is `-293.3333333333333`), and the corresponding Celsius form for 194. The port uses the one-rounding forms. This is a general method for porting exact-rational constants: multiply by the numerator first and divide by the denominator last.

### 4.4 The registry and the specializer

Conversions are registered under pairs of *unit expressions*. A unit expression is a symbol such as `kelvin` or a list such as `(/ pound (expt inch 2))`. Registering a conversion registers its inverse under the reversed pair. SDF's table is an `equal?` hash table, which compares lists structurally. JavaScript's `Map` compares keys by identity, so two separately built arrays `[sym("/"), …]` would be different keys. The port keys the table by the *printed form* of the pair, using the runtime's `write`, which produces the same text for structurally equal data:

```js
const key = (inputUnit, outputUnit) => write([inputUnit, outputUnit]);
```

This works because `write` is injective on the data that appears in unit expressions: symbols, numbers and lists of them.

`unit-specializer` takes a procedure and the units it was written for, and returns a procedure that takes the units a caller wants and builds the wrapper. Here is the book's use:

```js
makeSpecializedGasLawVolume = unitSpecializer(
  gasLawVolume,
  [expt, meter, 3],                     // output (volume)
  [div, newton, [expt, meter, 2]],      // pressure
  kelvin,                               // temperature
  mole,                                 // amount
);

conventionalGasLawVolume = makeSpecializedGasLawVolume(
  [expt, inch, 3],                      // output (volume)
  [div, pound, [expt, inch, 2]],        // pressure
  fahrenheit,                           // temperature
  mole,                                 // amount
);

sphereRadius(conventionalGasLawVolume(14.7, 68, 1))   // 7.04962463583981
```

```mermaid
flowchart LR
  A["14.7 psi"] -->|"psi → N/m²<br/>(registered: pound-to-newton / inch-to-meter²)"| B["101352.9 N/m²"]
  T["68 °F"] -->|"fahrenheit → kelvin<br/>(registered: unit:* of two conversions)"| K["293.15 K"]
  M["1 mol"] -->|"identity"| M2["1 mol"]
  B --> G["gasLawVolume<br/>(SI)"]
  K --> G
  M2 --> G
  G -->|"m³ → inch³<br/>(registered: unit:expt inch-to-meter 3, inverted)"| O["volume in inch³"]
  O --> S["sphereRadius → inches"]
  style G fill:#e8f0ff
```

Each converter is looked up once, when the specialized procedure is created. Calls then apply four plain functions around the original.

The book prints the result of this computation twice. Block 2.3:9 composes the conversions by hand and prints `7.049624635839811`. Block 2.3:12 goes through the specializer and prints `7.04962463583981`. The two differ in the last digit because the conversions are applied in a different order, so the intermediate results round differently. The port reproduces both numbers exactly, which shows that it performs the same floating-point operations in the same order as MIT Scheme. The printed form also matches because the runtime's printer reproduces MIT's shortest round-trip notation for flonums.

## 5. Abstracting a domain: checkers twice (§2.4)

### 5.1 The argument of the section

The last section makes its point by contrast. It first writes a move generator for checkers in the direct style: procedures that try a step, extend paths, continue jumps, enforce mandatory captures and crown kings. In that style the rules of the game and the mechanics of boards are mixed in the same procedures. Then it factors the program. A board-game *domain* (boards, pieces, coordinates, partial moves) is separated from the *rules* of checkers, and a game-independent *rule interpreter* runs the rules. Checkers becomes four short rules over the domain's vocabulary.

The book prints no output for this section. The claim to verify is that the factored program is the same game as the original. That makes the section a natural candidate for a differential test, described in 5.5.

### 5.2 The domain

The domain makes a set of assumptions about the games it supports: two players, a rectangular board, at most one piece per square, one piece moving per turn, and players alternating. The most consequential assumption is that all coordinates are relative to the player whose turn it is. Position `(0 . 0)` is that player's lower-left corner, and increasing row means forward. A rule therefore never asks which color it is moving; "forward" is always row + 1.

The board implements this by storing each piece in its owner's coordinates and flipping the coordinates of the opponent's pieces on lookup:

```js
export function boardGet(coords, board) {
  return (
    board.pieces.find((piece) =>
      coordsEq(piece.coords, piece.color === currentColor(board) ? coords : flipCoords(board, coords))) ??
    false
  );
}

export function flipCoords(board, coords) {
  return makeCoords(boardMaxColumn(board) - getColumn(coords), boardMaxRow(board) - getRow(coords));
}
```

Ending a turn changes only the index of the current color. The same stored pieces are then seen from the other side. Boards, pieces and pmoves are immutable (`Object.freeze`), and every operation returns a new one. Immutability is what lets the rule interpreter explore several continuations of a move from the same intermediate board.

Coordinates are Scheme pairs, `(column . row)`. The runtime represents a pair whose second element is not a list as a `Pair` object, which prints as `(2 . 2)`. A move's summary, such as `((2 . 2) (4 . 4) (2 . 6))`, is therefore printed in the same notation as SDF's REPL.

### 5.3 The monolithic generator

The original generator is a pipeline of five procedures:

```mermaid
flowchart TD
  P["current pieces"] -->|"for each piece"| EP["evolvePaths(piece, board)"]
  EP --> CNS["computeNextSteps: tryStep in each<br/>possible direction"]
  CNS -->|"some path jumps"| EJ["evolveJumps: extend jumping paths<br/>until no further jump"]
  CNS -->|"no jumps"| SIMPLE["simple moves"]
  EJ --> MJ["mandateJumps: if any path jumps,<br/>keep only jumping paths"]
  SIMPLE --> MJ
  MJ --> CK["crownKings: a man on the last row<br/>becomes a king"]
  CK --> MOVES["legal moves (paths)"]
```

`tryStep` contains the game's rules about a single step. One square diagonally is a simple move if the square is empty, provided the path has not already jumped. If an opponent occupies the square, the move is a jump, landing on the square beyond if that one is empty. Own pieces block. The port follows the Scheme closely, including its use of `and` returning either `false` or a value, which `computeNextSteps` then filters as `filter-map` does:

```js
export function tryStep(piece, board, direction, path) {
  const newCoords = coordsAdd(piece.coords, direction);
  if (!isPositionOnBoard(newCoords, board)) return false;
  const info = positionInfo(newCoords, board);
  if (info === UNOCCUPIED) return !pathContainsJumps(path) && [makeSimpleMove(newCoords, piece, board), ...path];
  if (info === OPPONENT) {
    const landing = coordsAdd(newCoords, direction);
    return isPositionOnBoard(landing, board) && isPositionUnoccupied(landing, board) &&
      [makeJump(landing, newCoords, piece, board), ...path];
  }
  if (info === SELF) return false;
  throw new Error("Unknown position info");
}
```

The rules of checkers appear in four places: which directions a piece may move in (`possibleDirections`), when a step is legal (`tryStep`), that jumps continue (`evolveJumps`), and that jumps are mandatory (`mandateJumps`). Each is interleaved with board mechanics. Changing a rule, for example allowing men to capture backward, means finding all the places it touches.

### 5.4 Rules and the rule interpreter

The factored version introduces the *partial move*, or pmove: the history of a move in progress. A pmove is a non-empty list of changes, newest first. Each change records a board, the moving piece as it stands on that board, and a set of flags (`captures-pieces`, `move-is-finished`). Operations such as `newPiecePosition`, `capturePieceAt` and `finishMove` return a new pmove with one more change. The old pmove is unchanged, so a rule can extend one pmove in several directions.

There are two kinds of rule. An *evolution rule* takes a pmove and returns a list of pmoves that extend it. An *aggregate rule* takes the list of all finished pmoves and returns a list, filtering or rewriting it. The interpreter evolves each piece's initial pmove until every branch is finished, then applies the aggregate rules:

```js
export function executeRules(initialPmoves, evolutionRules, aggregateRules) {
  const aggregate = aggregateRules.length === 0 ? identity
    : aggregateRules.slice(1).reduce((acc, rule) => compose(rule, acc), aggregateRules[0]);
  return aggregate(initialPmoves.flatMap((pmove) => evolvePmove(pmove, evolutionRules)));
}

export function evolvePmove(pmove, evolutionRules) {
  return evolutionRules
    .flatMap((evolutionRule) => applyEvolutionRule(evolutionRule, pmove))
    .flatMap((newPmove) => (isPmoveFinished(newPmove) ? [newPmove] : evolvePmove(newPmove, evolutionRules)));
}
```

The interpreter knows nothing about checkers. It also checks its rules: `applyEvolutionRule` verifies that every pmove a rule returns is *derived from* its argument, that is, the argument with changes added in front. SDF tests this by `eq?` on list tails. The port's `addChange` builds a new array that shares the change objects, so it compares change by change with `===`.

The order in which aggregate rules run follows from two definitions. `define-aggregate-rule` conses each new rule onto the front of the game's list. `execute-rules` combines the list with `(reduce compose (lambda (x) x) rules)`. SRFI-1's `reduce` folds from the head as `(compose rule accumulated)`, so for a list `(r2 r1)` the result is `(compose r1 r2)`, which runs `r2`, the newest rule, first. For checkers, `require-jumps` therefore runs before `coronation`. The order does not change the result here, since coronation keeps the capture flag, but it would matter for rules that do not commute. (The port's first comment on this function stated the opposite order. A scratch run of `executeRules([], [], [newest, oldest])` logged `newest then oldest`, and the comment was corrected. The code had followed SDF's fold all along.)

With the interpreter in place, checkers is four rules. The jump rule is representative:

```js
defineEvolutionRule(sym("jump"), checkers, (pmove) => {
  const jumps = getJumps(pmove);
  if (jumps.length > 0) return jumps;
  if (isPmoveEmpty(pmove)) return [];    // abandon this pmove
  return [finishMove(pmove)];
});
```

A pmove with no further jumps is finished if it has already jumped, and abandoned if it has not. The simple-move rule applies only to an empty pmove and finishes immediately. `coronation` and `require-jumps` are aggregate rules of one or two lines each. Each rule of the game now lives in exactly one place.

### 5.5 Two variants in one process, and the differential test

SDF loads either `checkers-original.scm` or `checkers-new.scm`, never both. Each file redefines the global procedures `summarize-move` and `get-final-board`, which the REPL calls, because a move is a path of steps in one version and a pmove in the other. An ES module cannot redefine another module's export, and the port wants both versions loaded so they can be compared. The port therefore gives each game object its own `summarizeMove` and `getFinalBoard`, and the REPL asks the game of the board it is showing:

```js
export const checkers = makeCheckers(generateMovesUsingRuleInterpreter, { summarizeMove, getFinalBoard });
```

The differential test, `test/unit/checkers.test.js`, plays 200 games with a seeded random source (mulberry32, seeds 1 to 200), each for at most 150 plies or until the side to move has no moves. At every position it computes the legal moves with both generators. It reduces each move to a string pair: the move's summary, and a canonical form of the board after it (side to move, plus the sorted list of pieces). The two sorted lists of pairs must be equal. A random move is then played and the game continues.

```text
14348 positions compared; moves played: 3400 captures, 400 multiple jumps, 648 crownings
```

The counts matter as much as the equality. A test that compared only opening positions would never reach a multiple jump or a coronation, which are the rules where the two versions differ most in structure. The test asserts that all three occur. A third test builds a position by hand, with a black man at `(2 . 2)` and red men placed so that a double jump is forced. It checks that both generators return exactly the one move `((2 . 2) (4 . 4) (2 . 6))`.

The REPL from SDF's `game-repl.scm` is ported as well. `newGame(makeBoard(checkers))` prints the board from the current player's side and numbers the legal moves:

```text
|  |R |  |R |  |R |  |R |
|R |  |R |  |R |  |R |  |
|  |R |  |R |  |R |  |R |
|  |  |  |  |  |  |  |  |
|  |  |  |  |  |  |  |  |
|B |  |B |  |B |  |B |  |
|  |B |  |B |  |B |  |B |
|B |  |B |  |B |  |B |  |

0 ((0 . 2) (1 . 3))
1 ((2 . 2) (3 . 3))
2 ((2 . 2) (1 . 3))
3 ((4 . 2) (5 . 3))
4 ((4 . 2) (3 . 3))
5 ((6 . 2) (7 . 3))
6 ((6 . 2) (5 . 3))
```

The order of moves comes from the order of `forward-diagonal-directions`, `((1 . 1) (-1 . 1))`. The first version of the REPL test expected move 6 to go right, and it failed on that assertion. The test was wrong, not the code: right comes before left in SDF's direction list.

## 6. How the chapter is checked

The port is checked at three levels, the same as chapter 3.

The **golden harness** (`flexjs/test/golden.js`) imports each example file, runs its blocks in order, prints each returned value with the runtime's MIT-compatible `write`, and compares the text with the output recorded for that block in an extraction of the book. It also counts, per section, how many of the book's code blocks the files account for. A block is accounted for when it is run, when it is a definition, or when it names the runtime module that holds its code (`lib`).

| Section | Code blocks | Outputs compared | Result |
|---|---|---|---|
| §2.1 combinators | 22/22 | 10 | all exact |
| §2.2 regular expressions | 10/10 | 1 | exact |
| §2.3 wrappers | 16/16 | 6 | all exact, including the two last-digit-sensitive floats |
| §2.4 abstracting a domain | 13/13 | 0 (the book prints none) | two blocks check the opening position: 7 moves, the same from both generators |
| §2.5 summary | 1/1 | 0 | runs |

The **unit tests** cover what the book shows without printing:

- `test/unit/ch2.test.js` runs SDF's own `combinators/text-examples.scm` assertions, including the multiple-value case `(a b c c b a)` that the book's text does not print. It also covers the arity table above, the translator's output for each combinator's special cases, the grep examples on `tests.txt`, and the unit-conversion algebra.
- `test/unit/checkers.test.js` is the differential test of 5.5, plus the forced double jump and the REPL.

Together with the chapter 3 suite, `make test` reports 66 blocks whose outputs match, 51 definitions, 120 library blocks, 2 skipped (both in §3.2, which the chapter 3 report explains), and no differences, errors or missing outputs.

## 7. Differences from SDF, collected

| SDF | flexjs | Consequence |
|---|---|---|
| `(values a b)` returns two values | a `MultipleValues` object; `values(x)` is `x` | passing multiple values where one is expected is not an error |
| `procedure-arity` from the implementation | `f.length` plus a scan of the source text | comments in parameter lists can mislead it; natives report `length` for both bounds |
| successive `define`s of `compose`, `spread-combine` | SDF's file's distinct names | each block names the version it uses |
| apply hooks hold a conversion's inverse | a `WeakMap` | conversions are plain functions |
| `equal?` hash table of unit pairs | `Map` keyed by `write` of the pair | relies on `write` being injective on unit expressions |
| exact rationals `5/9`, `9/5` | multiply first, divide last | nearest double to the exact value |
| MIT's n-ary `compose` in the wrappers | `utils.js compose`, beside the book's | two names for two procedures |
| `r:grep` through `run-shell-command`, file name unquoted | `std.popen`, file name quoted | names with spaces work |
| one checkers variant loaded, global `summarize-move` | both loaded, per-game `summarizeMove` | the variants can be compared in one process |
| `eq?` on pmove tails | `===` change by change | same relation, different representation |
| names with `:` `?` `!` | camelCase: `r:seq` → `rSeq`, `is-pmove-finished?` → `isPmoveFinished` | — |

## 8. What the chapter shows about JavaScript as a host for SDF

Chapter 3 needed an engine change because it redefines the meaning of a syntactic form. Chapter 2 needs none, and the reason is instructive. Every language in the chapter is built from procedure calls, and JavaScript's procedure calls are as general as Scheme's: first-class functions, closures, variadic parameters and spread arguments. The domain-specific languages of SDF do not require new syntax. They require that the host make combination cheap, and JavaScript does.

The gaps that remain are about procedures as data. MIT Scheme lets a program ask a procedure for its arity, return several values from it, and attach data to it while keeping it callable. JavaScript answers the first question incompletely (`length`), lacks the second, and supports the third in a different way (a `WeakMap` or a property, rather than an apply hook). Each gap has a library-level solution in fewer than 50 lines. The arity solution is the only one that depends on an engine detail: `Function.prototype.toString` returning source text, which QuickJS does when the source has not been stripped.

The checkers section shows a different kind of portability. Its design, with an immutable domain, rules as data and an interpreter that composes them, depends on nothing specific to Scheme. The port is a line-by-line translation. The one change was structural, not linguistic: SDF swaps variants by loading a different file, which redefines globals, and the port keeps both variants loaded and passes the variant-specific procedures in the game object. That change is what made the differential test possible.

## 9. Open questions and next steps

- The exercises of chapter 2 (2.1–2.11) are not answered. Exercise 2.2 asks for combinators that accept MIT-style arities with distinct minimum and maximum. `procedureArity` now provides them, but `getArity` still asserts they are equal.
- Exercise 2.8 (too much nesting) would change the translator's output; the book's printed output is of the unoptimized version, which the port reproduces.
- Chapter 4 (pattern matching and unification) is next. It is the first chapter that needs SDF's term representation throughout. The runtime's arrays-as-lists and `Pair` representation will carry it.
- Chapter 5 needs the planned JavaScript-in-JavaScript interpreter (*fjs*), which the ticket's design document describes.

## 10. Important project files

| Path (under `/home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs/`) | Content |
|---|---|
| `flexjs/runtime/values.js` | `values`, `callWithValues`, `valuesList` |
| `flexjs/runtime/utils.js` | MIT's n-ary `compose`, `identity`, `assert` |
| `flexjs/runtime/combinators/function-combinators.js` | all of §2.1; `procedureArity`, `parameterList` |
| `flexjs/runtime/regular-expressions/regexp.js` | the BRE translator, shell quoting, `rGrep` |
| `flexjs/runtime/wrappers/units.js` | unit conversions, registry, `unitSpecializer` |
| `flexjs/runtime/abstracting-a-domain/domain.js` | coordinates, pieces, games, boards |
| `flexjs/runtime/abstracting-a-domain/pmove.js` | changes and partial moves |
| `flexjs/runtime/abstracting-a-domain/game-interpreter.js` | `executeRules`, `evolvePmove` |
| `flexjs/runtime/abstracting-a-domain/checkers-original.js` | the monolithic generator |
| `flexjs/runtime/abstracting-a-domain/checkers-new.js` | the four rules |
| `flexjs/examples/ch2/` | the book's blocks, one file per section |
| `flexjs/test/unit/ch2.test.js`, `checkers.test.js` | unit and differential tests |
| `ttmp/2026/12/05/SDF-QJS-001--…/log/01-diary.md` | implementation diary, step 13 |

Commits on branch `sdf-qjs-001-flexjs`: 95d6184 (chapter 2), 61bf8df (`procedureArity` with defaults), 3041421 and 1e40b27 (corrections to comments and the diary).
