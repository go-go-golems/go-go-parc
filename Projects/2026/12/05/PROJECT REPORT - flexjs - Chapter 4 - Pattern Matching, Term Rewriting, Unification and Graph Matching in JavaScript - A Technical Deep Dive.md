---
title: "flexjs, chapter 4: pattern matching in JavaScript"
aliases:
  - flexjs chapter 4 report
  - SDF chapter 4 in JavaScript
  - SDF-QJS-001 report 4
tags: [project, javascript, quickjs, scheme, sdf, pattern-matching, unification, type-inference, graphs]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs
ticket: SDF-QJS-001
branch: sdf-qjs-001-flexjs
source_revision: ba2483e
---

# flexjs, chapter 4: pattern matching in JavaScript

*Software Design for Flexibility* (SDF), by Chris Hanson and Gerald Jay Sussman, is a book about programs whose behavior can be extended without rewriting them. Its code is MIT Scheme. **flexjs** runs the book's examples in JavaScript on QuickJS. Earlier reports cover [[PROJECT REPORT - flexjs - Chapter 2 - Combinators, Regular Expressions, Wrappers and a Rule-Interpreted Board Game in JavaScript - A Technical Deep Dive|chapter 2]] (domain-specific languages) and [[PROJECT REPORT - flexjs - Chapter 3 - Combining Arithmetics, Generic Procedures, Automatic Differentiation and User-Defined Types on a Reprogrammable QuickJS - A Technical Deep Dive|chapter 3]] (generic procedures and the modified engine).

Chapter 4, "Pattern Matching", builds one idea in four sizes. A *pattern* is a piece of data with holes in it, called *variables*. *Matching* a pattern against a datum finds values for the variables that make the two equal. §4.2 uses matching to rewrite algebraic expressions by rules. §4.3 builds the matcher itself, including variables that match a whole run of list elements. §4.4 generalizes matching to *unification*, where both sides may contain variables, and uses it to infer the types of a small Scheme program. §4.5 matches patterns against graphs instead of lists and uses that to find captures on a chess board.

The port reproduces all of it. 138 of the 139 code blocks in §4.2–4.5 run as JavaScript, including five that belong to exercises. The 40 outputs the book prints for them all agree exactly, with no numeric tolerance and no errata. The one block not ported prints the macro expansion of MIT Scheme's `rule` form, which the port does not have. Three exercises have printed answers (4.4, 4.6 and 4.20). The port solves them, and their six outputs are among the 40.

This report explains each section's design, the two Scheme features the port had to replace (quasiquote and a binding macro), and the detail that made the type-inference output reproducible: the order in which MIT Scheme evaluates arguments.

> [!summary]
> - **Patterns are written in Scheme syntax and read at run time.** A template tag, `sx`, turns `` sx`(* (? a) ${b})` `` into the list `(* (? a) <b>)`. It replaces quasiquote. A restriction such as `` (? n ${isPositive}) `` holds the JS function itself.
> - **A rule's handler receives the pattern variables by parameter name.** SDF's `rule` is a macro that binds each variable to its name. The port reads the handler's parameter names from its source text and matches them to the pattern's variables.
> - **The book's type-variable numbers are reproduced by imitating MIT's evaluation order.** MIT evaluates a combination's operands right to left. Making the type variables in that order, after ten earlier names, gives exactly the book's `(? type:17)` and `(? y:12)`.
> - **Graphs are built from bundles, and chess is a graph.** Each square is a node, each move adds edges labeled with the turn number, and black sees the board through a view that relabels every direction.

## 1. What chapter 4 asks of a host language

Every program in the chapter manipulates *symbolic expressions*: nested lists of symbols and numbers, such as `(+ (* 3 x) (* 4 x))`. Scheme reads them from text and prints them back as text. The rest of the chapter depends on that. A pattern is such an expression. So is a rule's result, a type, and a chess move. Before any algorithm could be ported, the port needed a convenient way to write such expressions in JavaScript.

The runtime already had the data representation from earlier chapters. A Scheme symbol is a `Sym`, interned so that `sym("x") === sym("x")`. A list is a JavaScript array. A dotted pair whose tail is not a list is a `Pair`. `#t` and `#f` are `true` and `false`. The printer `write` prints all of them in Scheme syntax, which is how the test harness compares the port's values with the book's printed outputs.

Chapter 4 adds four requirements on top of that:

| Requirement | Where SDF uses it | The port's answer |
|---|---|---|
| Write nested symbolic data with values spliced in | quasiquote in every rule and every pattern with a predicate | `read` and the `sx` template tag (`runtime/reader.js`) |
| Bind pattern variables to names in a handler | the `rule` macro (4.2:14) | `rule(pattern, handler)` reading the handler's parameter names (`runtime/arity.js`) |
| Compare data structurally | `eqv?`, `equal?` | `isEqv` (`Object.is`) and `isEqual` (`runtime/equal.js`) |
| Delay a computation until it is needed | `delay`, `force` for lazy graphs (4.5:5) | `runtime/delay.js`, Scheme promises rather than JS promises |

Two facilities from earlier work carry much of the chapter. Generic procedures (chapter 3) let the matcher, the unifier and the type inferencer be extended by adding handlers. Bundles (Appendix B) give graph nodes and the chess board a message-passing interface. Each needed one small addition. Generic procedures gained `constantGenericProcedureHandler`, a handler that ignores its arguments and returns a constant, which `match:var?` uses. Bundles gained the predicate-less form: MIT allows `(bundle #f …)`, and the chess board is one.

## 2. Writing patterns: a reader and a template tag

The simplest way to write `(+ (? a) (+ (? b) (? c)))` in JavaScript is a nested array of symbols:

```js
[sym("+"), [sym("?"), sym("a")], [sym("+"), [sym("?"), sym("b")], [sym("?"), sym("c")]]]
```

That is unreadable for patterns of the size the chapter uses, and it hides the correspondence with the book's text. The port therefore includes a Scheme reader. `read("(+ (? a) (+ (? b) (? c)))")` returns exactly the array above. The reader handles symbols, numbers, strings, `#t` and `#f`, the empty list, dotted pairs (`(a . b)` reads as a `Pair`) and `'x`, which reads as `(quote x)`.

A reader alone does not replace quasiquote. In Scheme, `` `(* ,a ,b) `` builds a list with the *values* of `a` and `b` in it, and `,@list` splices a list's elements in. Rules need this for their results, and patterns need it to embed predicates. JavaScript's tagged templates supply the missing half. The tag `sx` receives the literal text pieces and the substituted values separately:

```js
const isNumber = (x) => typeof x === "number";
sx`(+ (? x ${isNumber}) (? y ${isNumber}) (?? z))`   // a pattern with two restrictions
sx`(+ ${x + y} ...${z})`                              // a result: `(+ ,(+ x y) ,@z)
```

`sx` joins the text pieces with one placeholder character per substitution, taken from Unicode's private-use area (U+E000 plus the substitution's index). The reader treats a placeholder as an atom whose value is the substituted object. A placeholder preceded by `...` is spliced: its value must be an array, and its elements are inserted. Two properties follow from this design. A placeholder can never collide with a character of the pattern text, because no pattern uses private-use characters. And a substituted value is inserted as the object itself, not as a printed copy: in `` sx`(? n ${isPositive})` ``, the third element of the list *is* the function `isPositive`, so the matcher can call it.

The reader makes the port's examples read like the book. The book's 4.2:1 rule:

```scheme
(rule '(* (? a) (+ (? b) (? c)))
      `(+ (* ,a ,b) (* ,a ,c)))
```

becomes:

```js
rule(sx`(* (? a) (+ (? b) (? c)))`, (a, b, c) => sx`(+ (* ${a} ${b}) (* ${a} ${c}))`)
```

## 3. Term rewriting (§4.2)

### 3.1 Rules and the simplifier

A *rule* pairs a pattern with a handler. Applied to an expression, a rule matches the pattern; if the match succeeds, it calls the handler with the variables' values, and the handler's result replaces the expression. A handler may also refuse by returning `false`, which the matcher treats as a failed match. That is how a rule can carry a condition that patterns cannot express, such as "only if `a` sorts before `b`".

SDF writes rules in *continuation-passing style*. A rule does not return its result. It takes the data and two procedures, `succeed` and `fail`, and calls one of them. The port keeps that protocol exactly:

```js
// rules.js, 4.2:11
export function makeRule(pattern, handler) {
  const matchProcedure = compilePattern(pattern);
  return function theRule(data, succeed, fail) {
    const result = runMatcher(matchProcedure, data, (dict) => {
      const result = handler(...matchAllValues(dict));
      return result !== false && succeed(result, () => false);
    });
    return result !== false ? result : fail();
  };
}
```

The continuation style matters for the matcher underneath. When a handler returns `false`, the inner callback returns `false`, and the matcher responds by trying the next way of matching the same pattern (§4 explains how). A rule with the pattern `(+ (?? a) (? x) (?? b) (? y) (?? c))` therefore examines every pair of terms of a sum until its handler accepts one. No loop over pairs is written anywhere.

The simplifier applies a list of rules until none applies:

```js
// rules.js, 4.2:8
export function ruleSimplifier(theRules) {
  function simplifyExpression(expression) {
    const subexpressionsSimplified = Array.isArray(expression) ? expression.map((e) => simplifyExpression(e)) : expression;
    return tryRules(
      subexpressionsSimplified,
      theRules,
      (result, fail) => simplifyExpression(result), // a rule applied: simplify its result again
      () => subexpressionsSimplified,               // no rule applied: done
    );
  }
  return simplifyExpression;
}
```

It simplifies the subexpressions first, then tries the rules on the whole. When a rule succeeds, the result is simplified again from the beginning, so the process stops only at an expression no rule changes.

### 3.2 `rule` without a macro

The book's `rule` is a macro. `(rule '(* (? b) (? a)) (and (expr<? a b) `(* ,a ,b)))` expands into a lambda whose parameters are the pattern's variable names, so the handler body refers to `a` and `b` directly. JavaScript has no macros, and a procedure cannot inspect the body of another procedure's arguments. What a procedure *can* inspect is another function's source text: `f.toString()` returns it, and chapter 2's port already parses parameter lists out of it (`parameterList`, for `procedure-arity`).

`parameterNames(f)` builds on that parser and returns the names of a function's simple parameters, with or without defaults or a rest marker. It rejects destructuring patterns, because those do not name a single value. `rule` then maps names to positions:

```js
// rules.js, 4.2:14 as a procedure
export function rule(pattern, handler) {
  const names = matchPatternNames(pattern).map((s) => s.name);   // in order of first occurrence
  const params = parameterNames(handler);
  for (const p of params)
    if (!names.includes(p)) throw new Error(`rule: the handler's parameter ${p} is not a variable of ${write(pattern)}`);
  return makeRule(pattern, (...values) => handler(...params.map((p) => values[names.indexOf(p)])));
}
```

The parameters may come in any order and may name a subset of the variables. A misspelled parameter is an error when the rule is made, not a silent `undefined` when it fires. The book's 4.2:10 shows the positional form, `make-rule`, and the port keeps it: `makeRule` passes the values in the order the variables were first bound.

The approach has one limitation. QuickJS's compiler `qjsc` strips function source by default, and a function without source has no readable parameter names. The examples run from source, so they are unaffected. A compiled build of code that uses `rule` would have to keep the source.

### 3.3 algebra-1 and algebra-2

`algebra-1` has three rules: the associative law of addition, the commutative law of multiplication restricted so that it only puts factors in order, and the distributive law. Restricting commutativity is what makes the simplifier terminate. An unrestricted rule `(* a b) → (* b a)` would apply forever; the restricted one applies only when `(expr<? a b)` and its result is never rewritten back.

`expr<?` is a total order on expressions. The empty list sorts before numbers, numbers before symbols, symbols before lists. Within a type, numbers compare numerically, symbols by name, and lists first by length and then element by element. The book's first example:

```text
(algebra-1 '(* (+ y (+ z w)) x))
(+ (+ (* x y) (* x z)) (* w x))
```

`algebra-2` replaces the binary laws with n-ary ones that use segment variables, `(?? a)`, which match any run of consecutive elements (section 4 of this report shows how). Associativity flattens nested sums: `(+ (?? a) (+ (?? b)) (?? c))` becomes `(+ ,@a ,@b ,@c)`. Commutativity sorts adjacent terms, `(+ (?? a) (? y) (? x) (?? b))` when `x` sorts before `y`. Numeric rules add and multiply constants and remove additive zeros and multiplicative ones. The port's outputs:

```text
(algebra-2 '(* (+ y (+ z w)) x))   →  (+ (* w x) (* x y) (* x z))
(algebra-2 '(+ (* 3 (+ x 1)) -3))  →  (* 3 x)
```

Both agree with the book. The port exports `algebra-2`'s rules as an array, `algebra2Rules`, so that an extension can add to them; §3.5 uses that.

### 3.4 Pattern operators

A *pattern operator* (4.2:16–20) is a procedure defined by rules over its argument list. The last rule given is the default; rules attached later with `attachRule` are tried before it, and `overrideRule` puts a rule first. Factorial is the book's example:

```js
export const factorial = makePatternOperator(
  rule(sx`(0)`, () => 1),
  rule(sx`((? n ${(n) => n > 0}))`, (n) => n * factorial(n - 1)),
);
factorial(10);   // 3628800
```

The book also rebinds `-` as a pattern operator (4.2:17). JavaScript's `-` is not a binding that a program can replace. The project's operator hook can change what `-` does to objects, but `(- 5)` on a number never reaches the hook. The port defines the operator under the name `minus` instead and checks its two cases. The peephole optimizer of 4.2:18 ports directly; it merges `(push a) (pop b)` into `(move a b)` and two `or` instructions on the same register into one.

### 3.5 Exercise 4.4: collecting like terms

`algebra-2` sorts terms but does not combine them: `(+ (* 4 x) (* 3 x))` simplifies to `(+ (* 3 x) (* 4 x))` (4.2:6). Exercise 4.4 asks for an `algebra-3` that collects like terms, and gives a test case with its expected result.

The answer adds one rule to `algebra-2`'s. It reads each term as a coefficient and a list of factors: `(* 5 z)` is 5 and `(z)`, `(* w x)` is 1 and `(w x)`, a bare `z` is 1 and `(z)`. The rule's pattern matches any two terms of a sum, and its handler accepts them only when their factor lists are equal:

```js
rule(sx`(+ (?? a) (? x) (?? b) (? y) (?? c))`, (a, x, b, y, c) => {
  const term = collectLikeTerms(x, y);          // false unless the factors agree
  return term !== false && sx`(+ ...${a} ${term} ...${b} ...${c})`;
})
```

The combined term is `(* <sum of coefficients> <factors>)`, or `0` when the coefficients cancel. Everything else is left to `algebra-2`'s rules: `(* 1 …)` loses its 1, `(* a)` becomes `a`, and a 0 term sorts to the front of the sum, where `(+ 0 (?? x))` removes it. The exercise's case:

```text
(algebra-3 '(+ y (* x -2 w) (* x 4 y) (* w x) z (* 5 z) (* x w) (* x y 3)))
(+ y (* 6 z) (* 7 x y))
```

The three `w x` terms have coefficients −2, 1 and 1 and cancel. `z` and `(* 5 z)` give `(* 6 z)`, the two `x y` terms give `(* 7 x y)`, and `y` stays. The result agrees with the book.

## 4. The matcher (§4.3)

### 4.1 Match procedures

§4.3 builds the matcher used above. A pattern is compiled into a *match procedure* with the signature `(data, dictionary, succeed)`:

- `data` is a list whose *first* element is to be matched. Passing a list rather than the element itself lets a segment matcher consume several elements.
- `dictionary` holds the variable bindings made so far.
- `succeed(newDictionary, n)` continues the match. `n` is the number of elements of `data` the matcher consumed.

A match procedure returns whatever `succeed` returns, or `false` if it cannot match. Three kinds of match procedure cover all patterns. `matchEqv(constant)` consumes one element equal to the constant. `matchElement(variable)` consumes one element and binds the variable to it, or, if the variable is already bound, requires the element to equal the binding. `matchSegment(variable)` consumes any number of elements. `matchList(matchers)` consumes one element that is a list and matches its elements against the matchers in sequence.

The first test in the book shows the protocol with a receiver that formats the result:

```text
((match:element '(? x)) '(a b) (match:new-dict) result-receiver)
(success ((x a ?)) 1)
```

The element matcher consumed one element, `a`, and left `b` for whoever comes next.

### 4.2 Segment variables and backtracking

The segment matcher is where backtracking comes from:

```js
// matcher.js, 4.3:6
export function matchSegment(variable) {
  return function segmentMatch(data, dictionary, succeed) {
    if (!Array.isArray(data)) return false;
    const binding = matchLookup(variable, dictionary);
    if (binding !== false) return matchSegmentEqual(data, matchBindingValue(binding), (n) => succeed(dictionary, n));
    for (let i = 0; i <= data.length; i++) {
      const result = succeed(matchExtendDict(variable, data.slice(0, i), dictionary), i);
      if (result !== false) return result;
    }
    return false;
  };
}
```

It offers the shortest segment first. If the rest of the match, which runs inside `succeed`, returns `false`, the loop offers a segment one element longer. There is no explicit backtracking stack. The JavaScript call stack holds the state of every pending choice, and returning `false` unwinds to the most recent one.

A `succeed` procedure that always returns `false` therefore enumerates every match. The book's `print-all-results` prints each and returns `false`:

```text
((match:segment '(?? a)) '(z z z) (match:new-dict) print-all-results)
(success ((a () ??)) 0)
(success ((a (z) ??)) 1)
(success ((a (z z) ??)) 2)
(success ((a (z z z) ??)) 3)
#f
```

The same mechanism finds the solutions of `(a (?? x) (?? y) (?? x) c)` against `(a b b b b b b c)`: four ways to split six `b`s into `x y x`. The port prints them in the book's order, shortest `x` first, because its loop offers segments in the book's order.

### 4.3 Dictionaries

A dictionary is the list `(dict binding …)` and a binding is `(name value type)`, where the type is `?` or `??`. New bindings go on the front. The book prints dictionaries, so the representation is visible: `((y (b b b b b b) ??) (x () ??))` shows that `x` was bound first. The port keeps the representation as arrays, `[sym("dict"), [name, value, type], …]`, and the printed order agrees without any special handling.

### 4.4 Compiling patterns, and generic syntax

`compilePattern` turns a pattern into match procedures. A variable compiles by its type, a list compiles to `matchList` over its compiled elements, and anything else compiles to `matchEqv`. `runMatcher(matchProcedure, datum, succeed)` wraps the datum in a list and accepts a match only if it consumed exactly that one element.

What counts as a variable is not hard-wired. `match:var?`, `match:var-name` and `match:binding-value` are generic procedures with defaults. §4.5's graph matcher adds handlers to them so that its own variables, such as the anonymous `(?)` and the sequence variable `(?* name)`, are recognized by the shared dictionary code. The port defines them with chapter 3's `simpleGenericProcedure`, so this extension works the same way.

A variable may carry a *restriction*, a predicate its value must satisfy. 4.3:23 shows the form, `` `(expt (sin (? x)) (? n ,exact-positive-integer?)) ``, which the port writes with `sx` and a JS predicate. The element matcher checks the restriction before binding.

### 4.5 Exercise 4.6: `?:choice`

Exercise 4.6 asks for a pattern `(?:choice pattern …)` that matches the first of its alternatives that matches, and tries the next one if the rest of the match fails. Backtracking makes this short. The choice matcher calls each alternative with the same `succeed`; an alternative that fails, or whose continuation fails, returns `false`, and the next alternative is tried:

```js
export function matchChoice(matchers) {
  return function choiceMatch(data, dictionary, succeed) {
    for (const matcher of matchers) {
      const result = matcher(data, dictionary, succeed);
      if (result !== false) return result;
    }
    return false;
  };
}
```

SDF's `match:compile-pattern` is a `cond`, so the answer is a compiler with one more clause that compiles each alternative with itself. With `print-all-matches`, `(?:choice b (? x ,symbol?))` against `b` prints `()` (the constant alternative matched) and then `((x b ?))` (the variable alternative), followed by `#f`. The port prints the same, and its other two results, `((x z ?))` and `((y z ?))`, agree with the book.

## 5. Unification (§4.4)

### 5.1 From matching to unification

A matcher has variables on one side. A *unifier* allows variables on both sides and finds bindings that make the two sides identical. The book's first example unifies three partial descriptions of Benjamin Franklin:

```text
a: (((? gn) franklin) (? bdate) ((? dmo) (? dday) 1790))
b: ((ben franklin) ((? bmo) 6 1705) (apr 17 (? dyear)))
c: ((ben (? fn)) (jan (? bday) 1705) (apr 17 (? dyear)))

(unifier a (unifier b c))
((ben franklin) (jan 6 1705) (apr 17 1790))
```

Each pair is consistent, and unifying all three gives the full record. The order does not matter: the book unifies them in three orders and gets the same answer each time. So does the port.

A variable may be bound to an expression that contains other variables, and a binding must not contain the variable itself. `(? x)` and `(f (? x))` do not unify, because `x` would have to equal an infinite term. Checking this is the *occurs check*.

### 5.2 Dispatch on the first terms

The unifier works on two lists of terms at once and examines the first term of each. What it does depends on what kinds of terms those are, so SDF makes the choice a generic procedure, `unify:gdispatch`, with one handler per combination:

| Handler | First term of side 1 | First term of side 2 | Action |
|---|---|---|---|
| constant-terms | constant | constant | equal (`eqv?`) or fail |
| list-terms | list | list | unify the two lists' elements, then continue |
| element-var-thing | element variable | anything but a segment variable | bind the variable |
| thing-element-var | anything but a segment variable | element variable | bind the variable |
| segment-var-var | segment variable | segment variable | grab a segment, in either direction |
| segment-var-thing | segment variable | not a segment variable | grab a segment |
| thing-segment-var | not a segment variable | segment variable | grab a segment |
| (default) | | | fail |

Each handler returns a procedure `(dict, succeed, fail)`. Its `succeed` takes the new dictionary, a failure continuation, and the two lists of terms still to be unified, so the dispatcher can continue with the rest.

When two handlers apply, the dispatch store decides. Two element variables satisfy both element handlers. Chapter 3's simple dispatch store tries the newest handler first, as SDF's does, and the port defines the handlers in SDF's file order. The newer `thing-element-var` therefore runs, binding the variable on side 2. That choice is visible in the printed dictionaries, and with SDF's order they agree with the book.

### 5.3 Element variables and the occurs check

Binding an element variable is `maybe-substitute`. If both terms are the same variable, there is nothing to do. If the variable is already bound, its value replaces it and unification continues. Otherwise `do-substitute` makes the binding:

```js
// unify.js, 4.4:14
export function doSubstitute(v, term, dict) {
  const term2 = matchDictSubstitution(dict)(term);          // apply what is already known
  return (
    matchSatisfiesRestriction(v, term2) &&
    ((matchIsVar(term2) && matchVarsEqual(v, term2)) || !matchOccursIn(v, term2)) &&   // occurs check
    matchExtendDict(v, term2, matchMapDictValues(matchSingleSubstitution(v, term2), dict))
  );
}
```

The last line keeps the dictionary *idempotent*. Every existing binding has the new binding substituted into it, so no value in the dictionary mentions a bound variable. Reading a binding never requires chasing a chain.

### 5.4 Segment variables

§4.4.4 extends the unifier to segment variables. A segment variable facing a list of terms *grabs* an initial segment of them, shortest first, and the failure continuation it passes on grabs one term more. When both sides start with segment variables, either may grab from the other. The book prints all unifiers of `(a (?? x) (?? y) (?? x) c)` and `(a b b b (?? w) b b b c)`. There are nine, some with `w` bound to `()` and some with `y` bound to `((?? w))`. The port prints the same nine dictionaries in the same order, then `#f`.

Segment unification is not complete, and the book shows a case it misses (4.4:48): `(((?? x) 3) ((?? x)))` and `((4 (?? y)) (4 5))` should unify with `x = (4 5)` and `y = (5 3)`, but the grab strategy binds `x` before it sees the second element and never finds the answer. The port reproduces the miss, which is the book's output: `#f`.

### 5.5 Exercise 4.20: a more general unifier

The unifier's answer for `((?? x) 3)` and `(4 (?? y))` is `(4 3)`: `x = (4)` and `y = (3)` (4.4:50). That is a unifier but not the most general one. Any number of terms may stand between the 4 and the 3, and the general answer is `(4 (?? z) 3)` with `x = (4 (?? z))` and `y = ((?? z) 3)`. Exercise 4.20 asks how to obtain it.

The port's answer adds a choice to segment grabbing. Suppose segment variable `x` has grabbed a non-empty initial segment and the next term on the other side is an unbound segment variable `y`. Then `x` may end *inside* `y`. Before trying the segment as it is, the new grab tries a split with two fresh segment variables:

```text
x = <segment> (?? z)
y = (?? z) (?? z1)          and unification continues with (?? z1) in y's place
```

For the example, `x` grabs `(4)`, sees `(?? y)`, and splits: `x = (4 (?? z))`, `y = ((?? z) (?? z1))`. The remaining `3` then unifies with `(?? z1)`, giving `z1 = (3)`, and the substitution produces `(4 (?? z) 3)`, the book's answer.

Each split consumes `x`, so splitting cannot repeat without bound. The fresh names are chosen from `z`, `z1`, `z2`, … skipping every name in either pattern, which is why the printed variable is exactly `z`.

The implementation uses Appendix B's parameters. The new handlers are installed on `unifyGdispatch`, but they split only while the parameter `freshSegmentVar` holds a name generator. `unifierGeneral(p1, p2)` binds it with `parameterize` for the duration of the call. Outside such a call the handlers delegate to the book's `maybeGrabSegment`, so the ordinary `unifier` still prints `(4 3)` for 4.4:50. A unit test checks soundness on three cases: after substitution both sides are equal. That is a check, not a proof that the method finds the most general unifier in general. The book leaves the exercise open.

## 6. Type inference (§4.4.2)

### 6.1 Annotate, constrain, solve

§4.4.2 uses unification to infer types for a small Scheme subset: constants, variables, `if`, `lambda`, `define`, `begin` and procedure calls. The program runs in three passes, each a set of generic procedures over the expression kinds:

```mermaid
flowchart LR
  P["program<br/>(g (< x (f y)))"] --> A["annotate-expr<br/>every subexpression e becomes (t type e);<br/>unknown types are fresh variables"]
  A --> C["program-constraints<br/>equations (= type1 type2)"]
  C --> U["unify-constraints<br/>one unify call on all equations"]
  U --> S["substitute the solution<br/>into the annotated program"]
  U -->|no unifier| E["***type-error***"]
  style E fill:#f4d6d6
  style S fill:#d6f0d6
```

Annotation gives every subexpression a type. A number gets `(numeric-type)`. A variable gets the type in its environment cell, and a free variable gets a fresh type variable in the outermost frame. A call gets a fresh variable for its result. `+`, `<` and the other arithmetic operators have fixed procedure types in the top-level environment.

Constraint generation states what the code requires. For a call `(f a b)`, the operator's type must equal `(type:procedure (<type of a> <type of b>) <type of the call>)`. For an `if`, the predicate's type must be boolean and both branches must have the `if`'s type.

Solving joins all the equations into one unification: the left-hand sides as one list against the right-hand sides as another. That works because the unifier handles lists of terms. If no unifier exists the program has a type error, as in 4.4:38, where `id` is applied to both `2` and `#t`:

```text
(infer-program-types '(begin (define id (lambda (x) x)) (id 2) (id #t)))
***type-error***
```

### 6.2 Reproducing the book's type-variable numbers

Type variables are named after a root and a counter shared by the whole session: `(? type:17)`, `(? y:12)`. The book's 4.4:16 prints:

```text
(pp (infer-program-types '(g (< x (f y)))))
(t (? type:17)
   ((t (type:procedure ((boolean-type)) (? type:17)) g)
    (t (boolean-type)
       ((t (type:procedure ((numeric-type) (numeric-type)) (boolean-type)) <)
        (t (numeric-type) x)
        (t (numeric-type)
           ((t (type:procedure ((? y:12)) (numeric-type)) f)
            (t (? y:12) y)))))))
```

Two numbers survive into the output, 17 and 12. They depend on two things the book does not mention: how many names the session had created before, and the order in which annotation created the variables. The order depends on MIT Scheme. The combination handler is written as

```scheme
(make-texpr (type-variable)
            (make-combination-expr (annotate-expr operator env)
                                   (map (lambda (operand) (annotate-expr operand env)) operands)))
```

and MIT evaluates a combination's operands right to left. The operands are annotated first, then the operator, and the call's own type variable is made last. `map` itself applies its procedure left to right. Counting from zero in that order gives the following sequence for `(g (< x (f y)))`:

| Order | Variable | Made for |
|---|---|---|
| 1 | `x:1` | free variable `x` |
| 2 | `y:2` | free variable `y` |
| 3 | `f:3` | free variable `f` |
| 4 | `type:4` | the call `(f y)` |
| 5 | `type:5` | the call `(< x (f y))` |
| 6 | `g:6` | free variable `g` |
| 7 | `type:7` | the whole call |

With ten names made before, `y:2` and `type:7` become `y:12` and `type:17`, the book's numbers. Left-to-right order gives `type:1` for the whole call and `y:7`, and no starting count turns those into 17 and 12 together. The SDF workbench's own run, recorded in its `known.json`, prints `type:1` and `y:7`, the left-to-right order from zero.

The port's handlers make the variables in MIT's order explicitly:

```js
// type-resolver.js, coderef: annotate-combination
defineGenericProcedureHandler(annotateExpr, matchArgs(isCombinationExpr, isAnyObject), (expr, env) => {
  // right to left: the operands (map: left to right), the operator, then the type
  const operands = combinationOperands(expr).map((operand) => annotateExpr(operand, env));
  const operator = annotateExpr(combinationOperator(expr), env);
  return makeTexpr(typeVariable(), makeCombinationExpr(operator, operands));
});
```

The `if` and `lambda` handlers follow the same rule, and the example calls `setUniqueNameCount(10)` before 4.4:16. The output then agrees with the book character for character, after whitespace normalization of the pretty-printed form.

### 6.3 Back to declarations

`simplify-annotated-program` turns the solved annotation into readable declarations. For the iterative factorial of 4.4:18 it produces a `begin` with a `(declare-type …)` after each definition and at the top of each `lambda` body. The port's output agrees with the book's 4.4:19. That output contains no type variables, because every type in the program is determined.

## 7. Pattern matching on graphs (§4.5)

### 7.1 Graphs from bundles

A graph node is a bundle (Appendix B) with a list of edges. Each edge is a bundle holding a label and a value; the value is another node or any other object. The operations are named with SDF's names, as strings:

```js
const node = makeGraphNode(sym("pair"));
node("connect!", sym("car"), value);      // add an edge; a second edge with the same label is an error
node("edge-value", sym("car"));            // follow it
node("has-edge?", sym("cdr"));
```

Lists can be represented as graphs, with `pair` nodes linked by `car` and `cdr` edges and a shared `nil` node (4.5:1–4). An edge's value may be a delayed computation made with `delay`. The edge forces it the first time it is followed, so `list->lazy-graph` builds a list graph whose elements are computed on demand. The port uses Scheme promises (`runtime/delay.js`) because forcing must be synchronous; a JavaScript `Promise` cannot be forced.

### 7.2 Chess as a graph

The chess board is a graph of 64 square nodes. Each square has an edge to each neighbor, labeled by direction (`north`, `northeast`, …), and an `address` edge to its coordinates. Pieces are also edges: a square's edge labeled with the turn number holds the piece on it during that turn. A move does not overwrite anything. It writes the next turn's pieces under label `turn + 1` and returns a board for the next turn. The board is a bundle without a predicate (`(bundle #f …)` in SDF), with operations `node-at`, `piece-at`, `piece-in`, `address-of`, `set-piece-at`, `color` and `next-turn`.

### 7.3 Views: black sees the board rotated

A move pattern such as the knight's "north, north, east" means *forward* only for white. SDF does not write a second set of patterns for black. Instead, black's board presents every node through a *graph view*, which renames edge labels through a pair of inverse functions:

```js
export const rotate180View = makeGraphView(sym("inverse"), rotate180, rotate180);
// for black: node-at(address) = graphNodeView(nodes[invert(address)], rotate180View)
```

Through the view, a node's `north` edge is the underlying node's `south` edge, and every node reached through the view is wrapped in the same view. Addresses are inverted as well, so black's (0 0) is white's (7 7). One set of move patterns then serves both colors. A unit test checks that after white's first move black sees white's pawn at (7 4). It also checks a black capture taken from the end of SDF's chess-board.scm, which is found only through the rotated view.

### 7.4 Move patterns

A move is a *path pattern*: a starting variable, then edges to follow, with variables and restrictions on the nodes reached. The knight's basic move:

```js
export const basicKnightMove = sx`((? source-node ${occupiedBy(s("knight"))})
                                   north (?) north (?)
                                   east (? target-node ${maybeOpponent}))`;
```

`symmetrizeMove` produces the other directions by rewriting the edge labels with rotations and reflections. The knight's eight moves come from one reflection and two rotations. The port produces them in the book's order (NNE, NNW, EES, EEN, SSW, SSE, WWN, WWS, as the template block 4.5:13 lists them). Queens, rooks and bishops use repetition, `(* north (?* ,unoccupied))`: any number of steps through empty squares.

### 7.5 The graph matcher

The path language has edges (`label target`), repetition `(* …)` and `(+ …)`, optional parts `(opt …)`, and alternatives and conjunctions `(or (…) …)` and `(and (…) …)`. A target is a variable `(? name pred)`, a sequence variable `(?* name pred)`, or a constant. A restriction receives the value *and the dictionary*. That is how `maybe-opponent` can compare the target's piece with the piece on `source-node`.

The compiler follows the structure of §4.3's matcher with the roles of data and pattern adjusted for graphs. A match procedure takes `(object, dict, succeed)`, and `succeed(object2, dict2)` continues from the node reached. Repetition is greedy, as `gmatch:*` makes it:

```js
// graph-match.js, 4.5:48
export function gmatchStar(matcher) {
  return function matchStar(object, dict, succeed) {
    const r = matcher(object, dict, (object2, dict2) => matchStar(object2, dict2, succeed));
    return r !== false ? r : succeed(object, dict);
  };
}
```

A `?*` variable accumulates the nodes it passes, newest first. Reading its binding has to reverse them. As in SDF, this is a handler on the generic `match:binding-value` for bindings of type `?*`, so the shared dictionary code returns the nodes in path order. The graph matcher also adds handlers to `match:var?` and `match:var-name` so that `(?)` and `(?* name)` count as variables.

### 7.6 The captures

The book plays the Giuoco Piano opening (six moves) and asks whether white's knight on (5 2) can capture:

```text
(capture? the-board (make-address 5 2)
          `((? source-node ,(occupied-by 'knight)) north (?) north (?) west (? target-node ,maybe-opponent)))
(capture (knight white) (pawn black) (4 4))

(filter-map (lambda (path) (capture? the-board (make-address 5 2) path)) all-knight-moves)
((capture (knight white) (pawn black) (4 4)))
```

The port prints both. SDF's chess-board.scm records two more results in a comment block: white's bishop on (2 3) can take the pawn on (5 6), and after white's knight moves to (4 4), black's bishop on (5 3) can take the pawn on (2 6). The unit tests reproduce both. The second goes through `rotate-180-view` on black's turn.

## 8. How the chapter is checked

The golden harness (`test/golden.js`) runs every example block and compares each returned value, printed with `write`, against the output the book prints, after collapsing whitespace. For chapter 4:

| Section | Code blocks (exercise blocks included) | Ported | Outputs compared | Result |
|---|---|---|---|---|
| §4.2 term rewriting | 20 | 19 (4.2:15 skipped) | 4, plus 2 from exercise 4.4 | all exact |
| §4.3 the matcher | 25 | 25 | 13, plus 2 from exercise 4.6 | all exact |
| §4.4 unification | 43 | 43 | 14, plus 2 from exercise 4.20 | all exact |
| §4.5 graphs | 51 | 51 | 3 | all exact |

Blocks that print nothing are checked in other ways. A definition block runs. A block whose code lives in the runtime is listed with its location (`lib`) and covered by the code that uses it. Blocks whose text describes an effect contain an explicit check: 4.4:36's output is printed in the book as a separate data block, and the example compares against that text. The whole repository's run after this chapter is:

```text
blocks: 119 ok, 82 def, 215 lib, 3 skip, 0 DIFF, 0 ERR, 0 MISS; outputs compared: 181 (1 ≈, 3 book errata, 10 on kept lines)
```

The "≈", errata and kept-line counts all come from chapters 2 and 3. `test/unit/ch4.test.js` adds 13 tests covering paths no book output exercises. They test the reader's splicing and pairs, `parameterNames`, rules bound by name and misnamed parameters, the order `expr<?` imposes, pattern operators with attached and overriding rules, the occurs check, restrictions in the unifier, the general unifier's soundness, type errors, graph views and lazy edges, every graph-path operator, and illegal chess moves.

## 9. Differences from SDF, collected

| SDF | flexjs | Reason |
|---|---|---|
| quasiquote: `` `(+ ,a ,@b) `` | `` sx`(+ ${a} ...${b})` `` | JavaScript has no quasiquote; template tags supply the values |
| `(rule pattern body)`, a macro | `rule(pattern, (a, b) => body)`, by parameter name | no macros; parameter names read from source text |
| 4.2:15 prints the macro expansion | skipped | there is no expansion |
| 4.2:17 rebinds `-` | `minus` | operators are not bindings |
| `match-list?` (graph-match.scm) | `isMatchList` | the matcher's `match:list` is already `matchList` |
| type variables made in MIT's evaluation order | the same order, made explicit in the handlers | JavaScript evaluates left to right |
| bundle operation names are variable names | object keys, `"edge-value"` | a procedure cannot see variable names |
| Scheme promises | `delay`/`force` objects | JS promises cannot be forced synchronously |

## 10. What the chapter shows about JavaScript as a host for SDF

Chapter 4 needed no engine change. Its difficulties were syntactic. Scheme programs write data and code in the same notation and move between them with quote and quasiquote; JavaScript has neither. A reader plus a template tag recovers almost all of that. Only two places where SDF relies on macros needed a different mechanism: binding variables by name in `rule`, which source-text inspection handles, and printing an expansion, which has no counterpart.

The algorithms themselves carried over with their structure intact. Success and failure continuations are closures in both languages. Backtracking through the call stack works the same way. SDF's generic procedures already existed in the runtime from chapter 3, and the matcher, unifier and type inferencer are extended through them exactly as in the book. Even the one irreproducible-looking output, the type-variable numbers, became reproducible once the cause was identified: it was a fact about MIT's evaluation order, recoverable from the printed numbers themselves.

## 11. Open questions and next steps

- **Compiled builds and `rule`.** A bytecode build made with `qjsc`'s default stripping would break `parameterNames`. Either such builds keep source for rule-defining modules, or `rule` grows an explicit form, `rule(pattern, ["a", "b"], handler)`.
- **Exercises without printed answers.** Exercises 4.7–4.9 propose pattern syntax (`?:pletrec`, `?:ref`, `?:pnew`) as data blocks without outputs. They are not ported.
- **Chapter 5** ports SDF's evaluator: eval/apply, non-strict arguments, the analyzing evaluator, `amb` and continuations. It is the first chapter where the interpreter, rather than the runtime, is the object being extended.

## 12. Important project files

- Runtime support: `flexjs/runtime/reader.js` (`read`, `sx`), `flexjs/runtime/arity.js` (`parameterNames`), `flexjs/runtime/equal.js`, `flexjs/runtime/delay.js`, `flexjs/runtime/bundle.js`.
- The chapter's package, `flexjs/runtime/pattern-matching/`: `match-utils.js`, `matcher.js`, `rules.js`, `unify.js`, `type-resolver.js`, `graph.js`, `graph-match.js`, `chess.js`.
- Examples: `flexjs/examples/ch4/4.2-term-rewriting.js`, `4.3-design-of-the-matcher.js`, `4.4-unification.js`, `4.5-pattern-matching-on-graphs.js`, and the exercise files `4.2-exercises.js`, `4.3-exercises.js`, `4.4-exercises.js`.
- Tests: `flexjs/test/unit/ch4.test.js`; the golden harness `flexjs/test/golden.js`.
- Ticket: `ttmp/2026/12/05/SDF-QJS-001--…/log/01-diary.md`, step 15, records the decisions and the failures met while porting.
- Commits: c81917a (the port), ba2483e (diary and the rotated-view capture test).
