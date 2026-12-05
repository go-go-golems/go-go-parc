---
title: "flexjs, chapter 6: layered data, units and dependency tracking"
aliases:
  - flexjs chapter 6 report
  - SDF chapter 6 in JavaScript
  - SDF-QJS-001 report 6
tags: [project, javascript, quickjs, scheme, sdf, layering, units, provenance, generic-procedures]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs
ticket: SDF-QJS-001
branch: sdf-qjs-001-flexjs
source_revision: 74cb993
---

# flexjs, chapter 6: layered data, units and dependency tracking

*Software Design for Flexibility* (SDF), by Chris Hanson and Gerald Jay Sussman, is a book about programs whose behavior can be extended without rewriting them. Its code is MIT Scheme. **flexjs** runs the book's examples in JavaScript on QuickJS. Earlier reports cover [[PROJECT REPORT - flexjs - Chapter 3 - Combining Arithmetics, Generic Procedures, Automatic Differentiation and User-Defined Types on a Reprogrammable QuickJS - A Technical Deep Dive|chapter 3]], whose generic arithmetic this chapter extends, and [[PROJECT REPORT - flexjs - Chapter 5 - Interpreters for JavaScript in JavaScript, Non-Strict Arguments, amb and First-Class Continuations - A Technical Deep Dive|chapter 5]].

Chapter 6, "Layering", attaches extra information to values without changing the programs that compute with them. A *layered datum* is a base value, such as a number, together with *annotations* in named *layers*: the value's physical units in a unit layer, the sources it was derived from in a support layer. A *layered procedure* computes the base value of its result from the base values of its arguments, as an unlayered procedure would, and computes each annotation of the result with a handler belonging to that layer. When the arithmetic operators are layered procedures, a formula written for plain numbers computes units and provenance along with its value.

The chapter's central example is Newton's law of gravitation applied to the Earth and the Moon:

```js
const F = (m1, m2, r) => (G * m1 * m2) / square(r);

pp(F(MEarth, MMoon, aMoon));
// #[layered-datum 1.9805035857209e20]
// (base-layer 1.9805035857209e20)
// (unit-layer (unit kilogram 1 meter 1 second -2))
// (support-layer (support-set Wieczorek-2006 NASA-2006 Astronomical-Almanac-2016 CODATA-2018))
```

`F` is ordinary JavaScript. Its operands are layered data, and the result is a force in newtons (kilogram-meters per second squared) that knows which four published measurements it depends on.

All 40 code blocks of §6.1–6.4 run in the port, and the 7 outputs the book prints agree. One of them, 6.4:4, agrees with what SDF's code computes rather than with the book's text; §6 explains the difference.

> [!summary]
> - **Layering is one more extender of chapter 3's generic arithmetic.** `layeredExtender` adds handlers that apply when any argument is layered; each handler is a layered procedure whose base procedure is the generic operation itself, so base values are computed by whatever arithmetic is underneath (numeric, symbolic, functions).
> - **A layer supplies the handlers for its annotations by operator name.** The unit layer multiplies units for `*` and requires equal units for `+`; the support layer unions the supports, except that a product with an exact zero depends only on the zero.
> - **Two representational gaps had to be closed.** The book multiplies by the exact rational 1/2, which JavaScript cannot represent, so the port adds a `Ratio` type and an arithmetic for it. And a layered datum is a bundle, which is a JavaScript function, so the function extender had to learn that bundles are not functions.
> - **The printed support sets record SRFI 1's set-union order.** Reproducing `(support-set Wieczorek-2006 NASA-2006 …)` required implementing `lset-union` exactly as SRFI 1 specifies it.

## 1. The problem layering solves

Chapter 3 showed how to change what arithmetic means: install a symbolic arithmetic, and `a * 3` builds the expression `(* a 3)`. That changes the values. Chapter 6 keeps the values and adds information beside them.

The information in the chapter is of two kinds. Units are a check: adding meters to seconds is an error, and multiplying meters by meters gives square meters. Support is provenance: a value computed from the gravitational constant and the Moon's mass depends on the publications those numbers came from, and that dependence should follow the value through any computation. Neither kind of information should require rewriting `F`. The formula is about masses and distances, and it should be written once.

Layering separates the two concerns along a fixed line. The base value is computed exactly as before. Each layer contributes a rule, per operator, for computing its annotation of the result from the arguments. A new layer is a new set of rules; existing programs and existing layers are untouched.

## 2. Layered data

A layered datum maps layers to values. Its base layer always exists and holds the base value. In SDF it is a bundle, MIT Scheme's object of named procedures, and flexjs keeps that representation (the runtime's `bundle` was ported for Appendix B and chapter 4):

```js
export function makeLayeredDatum(baseValue, alist) {
  guarantee(isLayerAlist, alist, "makeLayeredDatum");
  if (alist.length === 0) return baseValue;
  const all = [[baseLayer, baseValue], ...alist];
  const entry = (layer) => all.find(([l]) => l === layer);
  return bundle(isLayeredDatum, {
    "has-layer?": (layer) => entry(layer) !== undefined,
    "get-layer-value": (layer) => entry(layer)[1],
    "annotation-layers": () => alist.map(([layer]) => layer),
    "summarize-self": () => [baseValue],
    "describe-self": () => all.map(([layer, value]) => [sym(`${layer("get-name").name}-layer`), value]),
  });
}

export function layeredDatum(baseValue, ...plist) { /* pairs up layer, value, layer, value, ... */ }
```

Two details matter. A datum with no annotations is just its base value: `makeLayeredDatum(3, [])` is `3`, so layered procedures return plain values when nothing is annotated. And a layer is identified by object identity, so two layers with the same name are different layers.

A *layer* is also a bundle. Its operations are `get-name`, `has-value?`, `get-value` (the datum's annotation in this layer, or the layer's default when the datum has none), `get-default-value`, and `get-procedure`, which §3 uses. `makeAnnotationLayer(name, constructor)` builds the common parts and passes them to a constructor that adds the layer-specific ones. The base layer is special: every object has a base value, and the base value of a plain number is the number.

```js
export const baseLayer = bundle(isLayer, {
  "get-name": () => sym("base"),
  "has-value?": (object) => true,
  "get-value": (object) => (isLayeredDatum(object) ? object("get-layer-value", baseLayer) : object),
  "summarize-self": () => [sym("base")],
});

export const baseLayerValue = layerAccessor(baseLayer);   // (x) => baseLayer("get-value", x)
```

The book prints layered data with MIT's `pp`, which shows the object and then one line per item of its description:

```text
#[layered-datum (* m m)]
(base-layer (* m m))
(unit-layer (unit kilogram 2))
```

The first line has no hash number. MIT prints a bundle that has a `summarize-self` operation with the summary in place of the hash, and chapter 7's cells print the same way (`#[cell x]`). flexjs's `bundle` now does likewise, and `pp` prints the items of `describe-self` through a `DESCRIBE` symbol that bundles set. Bundles without `summarize-self` still print as `#[name 12]`.

## 3. Layered procedures

### 3.1 The dispatcher

A layered procedure has a name, an arity, a base procedure, and a table of handlers by layer. Applying it does three things, in this order:

```js
function layeredProcedureDispatcher(metadata) {
  const baseProcedure = metadata("get-base-procedure");
  return function theLayeredProcedure(...args) {
    const baseValue = baseProcedure(...args.map(baseLayerValue));
    const annotationLayers = lsetUnion(...args.map((arg) => (isLayeredDatum(arg) ? arg("annotation-layers") : [])));
    return makeLayeredDatum(
      baseValue,
      annotationLayers.flatMap((layer) => {
        const handler = metadata("get-handler", layer);
        return handler ? [[layer, handler(baseValue, ...args)]] : [];
      }),
    );
  };
}
```

1. The base value is the base procedure applied to the arguments' base values.
2. The result's layers are the union of the layers any argument has. An argument without a layer contributes that layer's default to the handler (a plain number has no units and no support).
3. Each layer's handler receives the base value just computed and the original, layered arguments, so it can read any layer of any argument. A layer with no handler for this procedure is dropped from the result.

The handler for a layer comes from the procedure's own table if one was set with `defineLayeredProcedureHandler`, and otherwise from the layer: `layer("get-procedure", name, arity)`. This is the decision that makes layers extensible. The arithmetic operators do not know about units; the unit layer knows about the arithmetic operators.

The book's first example layers a squaring procedure:

```js
const square = (x) => x * x;
const layeredSquare = makeLayeredProcedure("square", 1, square);

layeredSquare(4);                                          // 16
layeredSquare(sym("m"));                                   // (* m m)
layeredSquare(layeredDatum(sym("m"), unitLayer, unit("kilogram", 1)));
// #[layered-datum (* m m)]  (base-layer (* m m))  (unit-layer (unit kilogram 2))
```

The second call produces `(* m m)` because the example runs under the symbolic arithmetic of chapter 3, as SDF's `layers/examples.scm` does, and `x * x` on a symbol reaches it through the operator hook. The third call gets its unit annotation from the unit layer's handler for `square`.

### 3.2 The layered extender

The operators become layered procedures through chapter 3's extender mechanism. An *extender* takes an arithmetic and returns a new arithmetic whose operations apply to a new kind of value and are defined in terms of the base arithmetic's operations. The symbolic extender, for instance, makes `*` on a symbol build an expression. The layered extender makes `*` on a layered datum a layered procedure whose base procedure is the base arithmetic's `*`:

```js
export function layeredExtender(baseArith) {
  const basePredicate = conjoin(arithmeticDomainPredicate(baseArith), complement(isLayeredDatum));
  return makeArithmetic(
    "layered",
    isLayeredDatum,
    [baseArith],
    (name, baseValue) => baseValue,
    (operator, baseOperation) =>
      makeOperation(
        operator,
        anyArg(operatorArity(operator), isLayeredDatum, basePredicate),
        makeLayeredProcedure(operator, operatorArity(operator), operationProcedure(baseOperation)),
      ),
  );
}
```

The operation applies when at least one argument is layered and the rest are in the base arithmetic's domain. The chapter installs it into a generic arithmetic:

```js
export function genericSymbolic() {
  const g = makeGenericArithmetic(makeSimpleDispatchStore);
  addToGenericArithmetic(g, numericArithmetic);
  addToGenericArithmetic(g, rationalArithmetic); // flexjs: MIT's numbers include exact rationals
  extendGenericArithmetic(g, functionExtender);
  extendGenericArithmetic(g, symbolicExtender);
  return g;
}

export function makeGenericWithLayers() {
  const g = genericSymbolic();
  extendGenericArithmetic(g, layeredExtender);
  return g;
}
```

`extendGenericArithmetic(g, extender)` applies the extender to `g` itself. The layered `*` handler's base procedure is therefore the generic `*`, which dispatches again on the base values. That is how one layered computation can have numeric base values (§6.1), symbolic ones (§6.4), or a mixture, with no change to the layered code. The installation also makes the JavaScript operators work: `G * m1` on two layered data is an operator on objects, so the engine's operator hook passes it to the installed generic arithmetic, which finds the layered handler.

The rational arithmetic line is the port's one change to the book's code; §5 explains it.

## 4. The unit layer

### 4.1 Units

A unit is a product of named base units with exact rational exponents: kilogram-meters per second squared is `(unit kilogram 1 meter 1 second -2)`. SDF stores it as a tagged list with a print method that hides the tag. flexjs stores the same association list in a `Unit` object whose printed form is SDF's:

```js
unit("second", -2, "meter", 1);   // (unit meter 1 second -2): sorted by name
unit("meter", 1, "meter", 2);     // Error: Base unit repeated
```

Keeping the factors sorted by name makes the arithmetic of units a merge. `unitMul` walks both sorted lists at once, adds the exponents of a base unit present in both, and drops a unit whose exponents cancel:

```js
export function unitMul(u1, u2) {
  const loop = (a, b) => {
    if (a.length > 0 && b.length > 0) {
      const [f1, f2] = [a[0], b[0]];
      if (f1[0] === f2[0]) {
        const n = exactAdd(f1[1], f2[1]);
        return n === 0 ? loop(a.slice(1), b.slice(1)) : [[f1[0], n], ...loop(a.slice(1), b.slice(1))];
      }
      return symbolLess(f1[0], f2[0]) < 0 ? [f1, ...loop(a.slice(1), b)] : [f2, ...loop(a, b.slice(1))];
    }
    return a.length > 0 ? a : b;
  };
  return alistToUnit(loop(unitToAlist(u1), unitToAlist(u2)));
}

unitMul(unit("kilogram", 1, "meter", 1, "second", -1), unit("second", -1));
// (unit kilogram 1 meter 1 second -2)       (book block 6.3:4)
```

Division multiplies by the inverse, `expt` multiplies every exponent, and `sqrt` raises to the exponent 1/2, which is why exponents are exact rationals rather than integers: `unitSqrt(unit("meter", 1))` is `(unit meter 1/2)`.

### 4.2 Handlers by operator

The unit layer's `get-procedure` maps each arithmetic operator to a rule on units, applied to the units of the arguments:

| Operators | Rule on units |
|---|---|
| `*`, `/`, `expt`, `invert`, `square`, `sqrt` | combine the exponents |
| `+`, `-`, `max`, `min` | the units must be equal; the result has them |
| `abs`, `negate`, `floor`, `round`, … | the argument's units |
| `sin`, `cos`, `exp`, `log`, … | the arguments must be unitless |
| binary comparisons (`<`, `=`, …) | the units must be equal; the result is unitless |

`expt` is the one handler that reads a base value: the exponent's units must not matter, so the handler takes the unit of the base and the base value of the power. The unit tests check SDF's own examples from `units.scm`: a mass times an acceleration is a force in kilogram-meters per second squared, `mass * expt(c, 2)` has the units of energy whether the exponent is a number or a unitless layered datum, and adding a mass to an acceleration fails with `incompatible units`.

## 5. Exact rationals

§6.4 computes kinetic energy as `(* 1/2 m (square v))`, and its printed result is the expression `(* (* 1/2 m) (square v))`. MIT Scheme reads `1/2` as an exact rational. JavaScript has no such number: `1/2` is the double 0.5, which MIT's printer would show as `.5`.

Two obvious substitutes do not work. The double 0.5 prints wrong. A symbol named `1/2` prints right inside the symbolic expression, but 6.4:4 multiplies `1/2` by a mass whose base value is the exact integer 0, and the support layer's rule for `*` depends on the product's factors being exact zeros (§7). With a symbol, `1/2 × 0` would be the expression `(* 1/2 0)`, and the support would come out wrong.

flexjs therefore adds exact rationals, in `runtime/rational.js`. A `Ratio` is a fraction of two safe integers in lowest terms with a denominator above 1, and `ratio(n, d)` returns a plain number when `d` divides `n`:

```js
ratio(1, 2);                          // 1/2
ratio(4, 2);                          // 2
exactAdd(ratio(1, 2), ratio(1, 3));   // 5/6
exactAdd(ratio(1, 2), 0.25);          // 0.75: a double makes the result a double
```

The port's convention for exactness, used throughout, is that an integer-valued number is exact. The exact rationals are therefore the `Ratio`s and the safe integers, and an exact zero is the number 0.

Rationals enter the arithmetic as an arithmetic of their own, `rationalArithmetic`, rather than as a change to chapter 3's numeric arithmetic. Its operations apply when at least one argument is a `Ratio` and the others are numbers; `+`, `-`, `*`, `/` and the comparisons are exact, and the other operators convert to doubles. Added to the generic arithmetic, it puts `Ratio`s in the domain of the symbolic extender too. The four cases the chapter meets each have exactly one applicable handler:

| Arguments of `*` | Handler that applies | Result |
|---|---|---|
| `1/2`, the symbol `m` | symbolic | `(* 1/2 m)` |
| `1/2`, a layered datum | layered | a layered datum |
| `1/2`, the number 0 | rational | `0` |
| `1/2`, `1/2` (in `+`) | rational | `1` |

## 6. Printing large numbers

6.1:4's force is about 1.98 × 10^20. As a double it is integer-valued: every double above 2^53 is. The runtime's printer, written for chapter 3, printed every integer-valued double below 10^21 as an integer, and gave `198050358572090000000`. MIT Scheme distinguishes exact integers from flonums, and the force is a flonum because its inputs are, so MIT prints `1.9805035857209e20`.

A double above 2^53 cannot be relied on to equal the integer it shows: the integers there are spaced 2 or more apart, and arithmetic on them rounds. flexjs now prints an integer-valued number as an exact integer only while it is a safe integer (below 2^53 in magnitude), and as an MIT flonum otherwise. The full test suite was rerun after the change; no earlier output was in the affected range.

## 7. The support layer

### 7.1 Support sets

A support set is the set of sources a value depends on, written `(support-set a b …)`. SDF represents it as a tagged list and computes unions with SRFI 1's `lset-union`. The order of elements in a union is visible in the book's printed outputs, so the port implements SRFI 1's specification exactly: the union of lists is a left fold, and each element of a later list that is not yet present is added at the *front*.

```js
export function lsetUnion(...lists) {
  return lists.reduce((ans, lis) => {
    if (lis.length === 0) return ans;
    if (ans.length === 0) return lis;
    return lis.reduce((acc, elt) => (acc.some((x) => Object.is(x, elt)) ? acc : [elt, ...acc]), ans);
  }, []);
}

lsetUnion([a, b], [c, d]);   // (d c a b)
```

The support of 6.1:4's force follows from this rule and from MIT's left fold of n-ary `*`, which makes `(* G m1 m2)` the product `(* (* G m1) m2)`:

| Step | Support of the result |
|---|---|
| `G * m1` | `(Astronomical-Almanac-2016 CODATA-2018)` |
| `… * m2` | `(NASA-2006 Astronomical-Almanac-2016 CODATA-2018)` |
| `square(r)` | `(Wieczorek-2006)` |
| `… / square(r)` | `(Wieczorek-2006 NASA-2006 Astronomical-Almanac-2016 CODATA-2018)` |

The JavaScript expression `G * m1 * m2` associates the same way, so the port computes the book's order without adjustment.

### 7.2 Exact zeros

The support layer's default handler gives a result the union of its arguments' supports. Multiplication and division are exceptions:

```js
export function supportMul(baseValue, arg1, arg2) {
  const v1 = baseLayerValue(arg1);
  const v2 = baseLayerValue(arg2);
  const s1 = supportLayerValue(arg1);
  const s2 = supportLayerValue(arg2);
  if (isExactZero(v1)) {
    if (isExactZero(v2)) return supportSetElements(s1).length < supportSetElements(s2).length ? s1 : s2; // arbitrary
    return s1;
  }
  return isExactZero(v2) ? s2 : supportSetUnion(s1, s2);
}
```

An exact zero times anything is zero, whatever the other factor is, so the product depends only on the zero's support. This is a statement about information, not arithmetic: if the measurement that produced the other factor were wrong, the product would still be zero. Division is similar for a zero numerator.

### 7.3 The two outputs of §6.4

With the layered arithmetic installed, the kinetic energy is one line:

```js
const KE = (m, v) => ratio(1, 2) * m * square(v);
```

For a symbolic mass from `cph` and a symbolic velocity from `gjs` (6.4:3), every layer is computed:

```text
#[layered-datum (* (* 1/2 m) (square v))]
(base-layer (* (* 1/2 m) (square v)))
(unit-layer (unit kilogram 1 meter 2 second -2))
(support-layer (support-set gjs cph))
```

`1/2` contributes no support, being a plain value. For a mass of exact zero from `jems` (6.4:4), the book prints:

```text
#[layered-datum 0]
(base-layer 0)
(unit-layer (unit kilogram 1 meter 2 second -2))
(support-layer (support-set jems))
```

The port prints the same unit and support layers, but the base value `(* 0 (square v))`. The computation is: `1/2 × 0` is the exact 0 (the rational handler), and `0 × (square v)` is a symbolic product, because SDF's symbolic extender builds an expression for any symbolic argument and does not simplify. The SDF workbench's run of the book's own code, recorded in the project's `known.json`, prints `(* 0 (square v))` as well; the book's session evidently used a symbolic arithmetic that simplified multiplication by zero. The harness counts this output as a book erratum. The support layer is unaffected by the difference: in the second multiplication the first factor's base value is the exact 0 either way, so the support is `jems`'s alone.

## 8. A layered datum is not a function

Chapter 3's function extender lets arithmetic combine functions: `(f * g)(x)` is `f(x) * g(x)`. Its domain predicate is "is a procedure", and in the runtime that was `typeof x === "function"`. A bundle is a JavaScript function, because it is called with an operation name. With layered data in the generic arithmetic, `G * m1` was therefore also a product of two functions to the function extender.

SDF's definition anticipates this: `function?` is `(and (procedure? object) (not (bundle? object)))`. The runtime's comment at that spot read "There are no bundles yet". The predicate now excludes bundles, and a unit test checks that a layered datum is not a function to the extender.

## 9. How the chapter is checked

The golden harness runs every example block and compares each value, printed with `write` (or `pp` where the book uses it), against the book's output after collapsing whitespace:

| Section | Code blocks | Ported | Outputs | Result |
|---|---|---|---|---|
| §6.1 using layers | 4 | 4 | 1 | exact |
| §6.2 implementing layers | 13 | 13 | 3 | exact |
| §6.3 layered arithmetic | 12 | 12 | 1 | exact |
| §6.4 dependencies | 11 | 11 | 2 | 6.4:3 exact; 6.4:4 as SDF's code computes it |

6.2:5 prints the unit layer with an elided body (its body is 6.2:10), and 6.3:13–14 are data blocks of exercise 6.1; neither kind is counted. The whole repository's run after this chapter:

```text
blocks: 148 ok, 116 def, 320 lib, 9 skip, 0 DIFF, 0 ERR, 0 MISS; outputs compared: 229 (1 ≈, 4 book errata, 10 on kept lines)
```

`test/unit/ch6.test.js` adds 8 tests: rational arithmetic and its fallback to doubles, the printing of integers around 2^53, units (sorting, repeated units, cancellation, rational exponents), SRFI 1's union and adjoin order, layered data that are not functions, SDF's `units.scm` examples through the arithmetic, SDF's `dependencies/examples.scm` examples, and a layered procedure given a handler of its own.

## 10. Differences from SDF, collected

| SDF | flexjs | Reason |
|---|---|---|
| exact rational `1/2` | `ratio(1, 2)`, a `Ratio` | JavaScript numbers are doubles |
| `generic-symbolic` of numeric, function, symbolic | the same plus `rationalArithmetic` | the arithmetic has to compute with `Ratio`s |
| exact vs. inexact numbers | a safe integer is exact; other numbers print as flonums | doubles carry no exactness flag |
| a unit is a tagged list with a print method | a `Unit` object with the same printed form | the same printed form with no tag to hide |
| 6.4:4 prints base value `0` | `(* 0 (square v))` | SDF's symbolic arithmetic does not simplify; the workbench agrees |
| bundles print `#[name summary]` | the same, now implemented in `bundle` | the book's transcripts |
| `function?` excludes bundles | the same, now implemented | layered data are JS functions |

## 11. What the chapter shows about JavaScript as a host for SDF

Chapter 6 needed no engine change and no interpreter. Layering is a library on chapter 3's generic arithmetic, and the operator hook from chapter 3 is what lets `(G * m1 * m2) / square(r)` remain a plain JavaScript expression while it computes three layers. The design carried over with its structure intact: layers as bundles with per-operator handlers, layered procedures as dispatchers, and the layered extender as one more extender.

The difficulties were in the data. JavaScript's single number type has no exact rationals and no exactness flag, and both appear in the chapter's outputs: `1/2` in an expression, `1.9805035857209e20` printed as a flonum, and the support rule that depends on exact zeros. Each was closed with a convention or a small type: a `Ratio` class and its arithmetic, "safe integers are exact", and "the number 0 is the exact zero". The other difficulty was an assumption from an earlier chapter, that a JavaScript function is a procedure, which stopped holding once objects that are functions became values in the arithmetic.

## 12. Open questions and next steps

- **Rationals elsewhere.** `rationalArithmetic` is added only where a chapter needs it. Appendix B's examples rewrote rational constants instead; they could now use `ratio`.
- **Exercise 6.1** asks for derived units, so that `(unit kilogram 1 meter 2 second -2)` can print as `(unit joule 1)`; its two blocks are data, and the exercise is not ported.
- **Chapter 7** (propagation) builds cells and propagators on the support layer and support sets of this chapter.

## 13. Important project files

- `flexjs/runtime/layers/`: `layered-data.js`, `units.js`, `support-sets.js`, `support-layer.js` (513 lines with the index).
- `flexjs/runtime/rational.js`: `Ratio` and `rationalArithmetic`.
- Changed for the chapter: `flexjs/runtime/bundle.js` (summaries, descriptions), `flexjs/runtime/print.js` (`pp`, `writeNumber`), `flexjs/runtime/standard-arith.js` (`isFunction`).
- Examples: `flexjs/examples/ch6/6.1-using-layers.js`, `6.2-implementing-layers.js`, `6.3-layered-arithmetic.js`, `6.4-annotating-values-with-dependencies.js`.
- Tests: `flexjs/test/unit/ch6.test.js`.
- Ticket: `ttmp/2026/12/05/SDF-QJS-001--…/log/01-diary.md`, step 17.
- Commits: 0c28e81 (the port), 74cb993 (diary).
