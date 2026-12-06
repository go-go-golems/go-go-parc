---
title: "flexjs, chapter 7: propagators, premises, value sets and dependency-directed search"
aliases:
  - flexjs chapter 7 report
  - SDF chapter 7 in JavaScript
  - SDF-QJS-001 report 7
tags: [project, javascript, quickjs, scheme, sdf, propagators, truth-maintenance, search]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/2026-12-05--software-flexibility-quickjs
ticket: SDF-QJS-001
branch: sdf-qjs-001-flexjs
source_revision: d78a286
---

# flexjs, chapter 7: propagators, premises, value sets and dependency-directed search

*Software Design for Flexibility* (SDF), by Chris Hanson and Gerald Jay Sussman, ends with a chapter on *propagation*. In this model of computation, independent machines (*propagators*) read from and add to shared stores of information (*cells*). **flexjs** runs the book's MIT Scheme examples in JavaScript on QuickJS. This report covers chapter 7, the last chapter of the port. It builds on [[PROJECT REPORT - flexjs - Chapter 6 - Layered Data, Units and Dependency Tracking on a Generic Arithmetic - A Technical Deep Dive|chapter 6's layered data and support sets]] and on [[PROJECT REPORT - flexjs - Chapter 3 - Combining Arithmetics, Generic Procedures, Automatic Differentiation and User-Defined Types on a Reprogrammable QuickJS - A Technical Deep Dive|chapter 3's generic arithmetic]].

The chapter's example is the distance to the star Vega. Two kinds of measurement determine it:

- the star's *parallax*, the angle by which it appears to shift as the Earth moves around the Sun;
- its *magnitudes*, how bright it appears and how bright it is.

Astronomers have published several measurements of each, with different error bars, and some of them contradict each other. The propagator network computes the distance from whatever has been told, narrows it as measurements arrive, reports which publications each conclusion depends on, and detects contradictions. When a publication is retracted it backs off, without recomputing anything.

```text
(inquire Vega-parallax-distance)
((vega-parallax-distance)
 (has-value (interval 7.6576e0 7.6787e0))
 (depends-on gatewood-dejonge1995 fvanleeuwen2007nov)
 (because ((p:/ c:* c:parallax<->distance)
           (au 4.8481e-6)
           (t (interval 6.3137e-7 6.3312e-7)))))
```

The same machinery, given an `amb` that makes hypothetical premises, solves combinatorial puzzles by *dependency-directed backtracking*. The search records which sets of choices caused each contradiction and never makes those choices together again.

All 71 code blocks of §7.1–7.5 are ported. Every printed output of the Vega session agrees with the book, or, where the book abbreviates its transcript, with the full transcript that the SDF workbench recorded. The Pythagorean-triple search prints the book's four answers and its final contradiction. The multiple-dwelling puzzle gives the book's answer. The count of contradictions processed on the way to that answer differs from the book's; §9 explains why the port does not chase it.

> [!summary]
> - **The port is a library, not an interpreter.** It is about 2,300 lines in `runtime/propagation/`, one module per SDF file. It reuses chapter 6's layered data for support and adds a third layer that records reasons.
> - **Every order matters.** Which premise a contradiction blames depends on the order of elements in value sets, nogood lists, support sets and the scheduler's queue. Reproducing SDF's own test expectations for four search networks exactly (124, 172, 160 and 160 contradictions) is the evidence that the port's orders are MIT's.
> - **Three host features stand in for three Scheme features:**
>   - two tables, `p` and `c`, for SDF's global variables `p:+`, `c:tan`, …;
>   - a tagged exception for the continuation that aborts a run;
>   - ES module cycles for SDF's mutually recursive files.
> - **Printing is part of the specification.** `inquire` prints numbers to five significant digits in scientific notation, which needed a model of MIT's `param:flonum-printer-cutoff`.

## 1. Cells and propagators

A *cell* holds what is known about one quantity. That knowledge is partial: a cell may know nothing, a number, or an interval in which the number lies. It can only grow. Telling a cell something *merges* the new information with what it has. Merging an interval with a narrower one keeps their intersection. Merging two intervals that do not overlap gives a *contradiction*.

A *propagator* is a procedure with input cells and output cells. When one of its inputs gains information, the propagator is *alerted*; when it runs, it computes from the inputs' current values and adds the result to its outputs. A *primitive propagator* wraps a single function: `p:*` adds the product of its two inputs to its output. A *constraint propagator* relates cells in every direction by combining primitive ones. `c:*` makes three of them, so that any two of the cells x, y and product determine the third:

```js
c["*"] = defineCProp("c:*", (x, y, product) => {
  p["*"](x, y, product);
  p["/"](product, x, y);
  p["/"](product, y, x);
});
```

The Vega network relates a parallax angle to a distance. The distance in parsecs is the astronomical unit (AU) divided by the tangent of the parallax:

```js
const cParallaxDistance = defineCProp("c:parallax<->distance", (parallax, distance) => {
  const [t, AU] = letCells("t", ["au", AU_IN_PARSECS]);
  c.tan(parallax, t);
  c["*"](t, distance, AU);
});

const VegaParallaxDistance = makeCell("vega-parallax-distance");
const VegaParallax = makeCell("vega-parallax");
cParallaxDistance(VegaParallax, VegaParallaxDistance);
```

```mermaid
flowchart LR
  P[vega-parallax] -->|p:tan| T[t]
  T -->|p:atan| P
  T -->|p:*| AU[au = 4.8481e-6]
  D[vega-parallax-distance] -->|p:*| AU
  AU -->|p:/| D
  AU -->|p:/| T
  T -.->|input| D
  D -.->|input| T
```

`c:parallax<->distance` is a *compound propagator*: it builds its inner network the first time one of its cells has a usable value. This keeps a large network from being built before any information reaches it.

### 1.1 The scheduler

Propagators do not call each other. A cell whose value changes alerts its *neighbors*, the propagators that read it. The scheduler keeps the set of alerted propagators and `run` executes them in rounds:

```js
function runAlerted() {
  for (;;) {
    for (const propagator of alertedPropagators("get-all-and-clear!")) {
      currentPropagator = propagator;
      activatePropagator(propagator);
    }
    if (alertedPropagators("is-empty?")) return DONE;
  }
}
```

The set is a list with the newest propagator first. A propagator that is already alerted is not added again, and `get-all-and-clear!` reverses the list, so each round runs propagators in the order they were first alerted. Nothing in the book's text specifies this order. It matters for the search in §8, because the order in which propagators run decides which contradiction is found first.

### 1.2 The flow of one increment

```mermaid
sequenceDiagram
  participant U as tell / propagator
  participant C as cell
  participant M as cell merge
  participant S as scheduler
  U->>C: add-content!(increment)
  C->>M: merge(content, increment)
  M-->>C: new content
  C->>C: strongest = strongestValue(content)
  alt strongest unchanged
    C-->>U: content-unchanged
  else strongest is a contradiction
    C->>C: handleCellContradiction (§8)
  else changed
    C->>S: alert neighbors
  end
  U->>S: run()
  S->>S: activate alerted propagators, round by round
```

The cell's code is short:

```js
function testContent() {
  const strongest2 = strongestValue(content);
  if (isEquivalent(strongest, strongest2)) { strongest = strongest2; return CONTENT_UNCHANGED; }
  if (isGeneralContradiction(strongest2)) { strongest = strongest2; handleCellContradiction(me); return CONTRADICTION; }
  strongest = strongest2;
  alertPropagators(neighbors);
  return CONTENT_CHANGED;
}
```

## 2. Partial information

Four generic procedures define what information is and how it combines; later modules add handlers for new kinds of information.

| Procedure | Meaning | Default |
|---|---|---|
| `merge(content, increment)` | the combination, or `theContradiction` | equal values merge to themselves |
| `isEquivalent(a, b)` | the same information | `eqv`; numbers within a relative tolerance of 10⁻¹⁰ |
| `valueImplies(a, b)` | `a` says at least what `b` says | `eqv` |
| `unusableValue(x)` | `false`, or why `x` cannot be computed with | `false` |

`theNothing` (no information) and `theContradiction` are distinct objects, written `(the-nothing)` and `(the-contradiction)`. A primitive propagator does nothing while any input is unusable.

Intervals, from SDF's examples, are tagged lists `(interval low high)` with three handlers:

- a `merge` handler that keeps the intersection and returns `theContradiction` when the intersection is empty;
- a `valueImplies` handler: a subinterval implies its superinterval;
- an arithmetic extender, so that `p:*` multiplies intervals.

```js
export function mergeIntervals(content, increment) {
  const newRange = intersectIntervals(content, increment);
  if (isIntervalEqual(newRange, content)) return content;
  if (isIntervalEqual(newRange, increment)) return increment;
  if (isEmptyInterval(newRange)) return theContradiction;
  return newRange;
}
```

Returning `content` or `increment` itself, rather than an equal new interval, matters to the layers. The support and reason layers keep the annotation of whichever argument survived the merge (§3).

## 3. Support, premises and reasons

### 3.1 Support

A value told to a cell carries its *premises*: the publication it came from. The port represents it as a chapter 6 layered datum with a support layer:

```js
tell(VegaParallax, plusMinusToInterval(masToRadians(125), masToRadians(50)), "fgwvonstruve1837");
// adds supported(interval, (support-set fgwvonstruve1837), i-told-you-so)
```

The arithmetic propagators are layered procedures: `setupPropagatorSystem` extends the base arithmetic with chapter 6's layered extender, and the core propagators are built on the result. A computed value's support is therefore the union of its inputs' supports. A *premise* is believed or not, and a value is usable only while all its premises are believed:

```js
defineGenericProcedureHandler(strongestValue, matchArgs(isLayeredDatum), (elt) =>
  allPremisesIn(supportLayerValue(elt)) ? elt : theNothing);
```

Merging layered values needs a rule for the support of the result. The base value of a merge is often one of the two arguments: a narrower interval wins, and equal values merge to the first. In that case the result's support is that argument's support, not the union. The rule matters: told a wide interval by one source and a narrow one by another, the cell should depend only on the narrow one.

```js
export function supportMerge(mergedValue, content, increment) {
  if (isEquivalent(mergedValue, baseLayerValue(content))) return supportLayerValue(content);
  if (isEquivalent(mergedValue, baseLayerValue(increment))) return supportLayerValue(increment);
  return supportSetUnion(supportLayerValue(content), supportLayerValue(increment));
}
```

### 3.2 Reasons

A third layer, the *reason layer*, records why a value is what it is, for `inquire` to print. A reason takes one of three forms:

- **absolute:** a symbol, such as `i-told-you-so` or `hypothesis`;
- **propagation:** the propagator and the argument values it computed from;
- **merge:** the two values a merge combined.

The layer's handler for every layered procedure is the same: it records the procedure's application.

```js
"get-procedure": (name, arity) => (baseValue, ...args) => propagationReason(args),
```

`propagationReason` needs the propagator that is running. SDF passes it in a parameter, `current-reason-source`, which `activate-propagator!` binds. The port uses the runtime's R7RS parameters (`runtime/parameters.js`, ported for Appendix B); `parameterize` restores the old value in a `finally` block, so a run aborted by an exception (§7.4) leaves the binding correct.

## 4. Value sets: retracting without recomputation

If a cell merged everything it was told into one value, retracting a premise would require recomputing the cell from scratch. SDF's cells instead keep a *value set*: every element they have been told, each with its support. Their strongest value is computed by merging the elements whose premises are all believed:

```js
export function strongestConsequence(set) {
  return set.elements
    .filter((elt) => allPremisesIn(supportLayerValue(elt)))
    .reduce((content, increment) => mergeLayered(content, increment), theNothing);
}
```

Retracting a premise changes which elements pass the filter. The cell's strongest value changes, and only the cell's neighbors run again. Adding an element drops elements it *subsumes*, those that say less on more support, and the new element goes to the front of the set:

```js
export function valueSetAdjoin(set, elt) {
  if (set.elements.some((old) => elementSubsumes(old, elt))) return set;
  return makeValueSet(lsetAdjoinWith(isEquivalent, set.elements.filter((old) => !elementSubsumes(elt, old)), elt));
}
```

The front-insertion is visible in the output. After three parallax measurements have been told, the port's value set for `vega-parallax` has the supports `(gatewood-dejonge1995) (jrussell-etal1982) (fgwvonstruve1837)`, newest first. The fold merges them in that order, and the contradiction between Gatewood's and Russell's intervals gets the support `(jrussell-etal1982 gatewood-dejonge1995)`, because SRFI 1's `lset-union` puts the second set's new elements in front. Block 7.1:12 of the book prints exactly that order.

## 5. The Vega session

The book's §7.1 tells the parallax network four measurements, retracts two, asserts one again, then adds the magnitude network and connects the two distances with `c:same`. The port runs the same session:

| Block | Action | Result in `vega-parallax-distance` |
|---|---|---|
| 7.1:4 | tell von Struve 1837: 125 ± 50 mas | (interval 5.7143 13.333) |
| 7.1:10 | tell Russell et al. 1982: 124.3 ± 4.9 | (interval 7.7399 8.3752), on Russell alone |
| 7.1:12 | tell Gatewood and de Jonge 1995: 131 ± 0.77 | contradiction in `vega-parallax` |
| 7.1:13 | retract Gatewood and de Jonge | back to Russell's interval |
| 7.1:15 | tell van Leeuwen 2007: 130.23 ± 0.36 | contradiction with Russell |
| 7.1:16 | retract Russell | (interval 7.6576 7.7), on van Leeuwen |
| 7.1:17 | assert Gatewood and de Jonge | (interval 7.6576 7.6787), on both |
| 7.1:23 | `c:same` with the magnitude distance | (interval 7.663 7.6787), four premises |
| 7.1:25 | retract Gatewood and de Jonge | (interval 7.663 7.7), three premises |

After 7.1:23 information flows backwards as well. The parallax distance narrows the magnitude network's cells, and 7.1:27–30 show the apparent magnitude, the absolute magnitude and the parallax itself improved by the other measurements.

### 5.1 Exactness in a milliarcsecond conversion

Block 7.1:6 prints an interval to 17 digits: `(interval 3.6361026083215196e-7 8.48423941941688e-7)`. It is computed by `mas->radians`, which SDF defines in its `text-code.scm`, not in the book's text:

```scheme
(define (mas->radians mas) (dms->radians (list 0 0 (/ mas 1000))))
```

MIT computes `(/ 125 1000)` as the exact rational 1/8. `dms->radians` divides by 3600 exactly as well, and the value becomes a floating-point number only when it is multiplied by 2π/360. The JavaScript expression `125 / 1000 / 3600` rounds after each division. The port uses chapter 6's exact rationals for the conversion, so that it rounds once, as MIT does:

```js
export function xmsToX(xms) {
  return exactAdd(exactAdd(xms[0], exactDiv(xms[1], 60)), exactDiv(xms[2], 3600));
}
export function masToRadians(mas) {
  return dmsToRadians([0, 0, exactDiv(mas, 1000)]);
}
```

With `mas` a float such as 124.3, `exactDiv` falls back to floating-point division, which is what MIT does with a flonum. The outputs of 7.1:6–7 print with the book's 17 digits.

### 5.2 Printing to five digits

`inquire` binds MIT's `param:flonum-printer-cutoff` to `(relative 5 scientific)`. Under it, flonums print with five significant digits, always in scientific notation: `5.7143e0`, `1.8e-2`, `4.8481e-6`. Exact integers are unaffected. The port's printer gained a cutoff of the same form:

```js
withFlonumPrinterCutoff({ relative: 5, display: "scientific" }, () => cpp([pathOf(cell), ...inquireValueDescription(value)]));
```

The book is not uniform here. Blocks 7.1:9 and 7.1:27–30 print in scientific notation, as the code specifies. Blocks 7.1:11–25 print positionally (`7.7399`), and most of the book's inquire outputs leave out the `because` clause. SDF's own expected transcripts in `text-code.scm` include the clauses, and for 7.1:11–25 they expect scientific notation (`7.7399e0`). The port prints both. The golden harness therefore compares those blocks with the SDF workbench's full transcript in `known.json`, token by token with numbers equal to a relative 10⁻⁴, and they all agree. The harness labels such a match "book erratum". Here it means only that the book abbreviated the output.

## 6. The interface: tell, retract, assert, inquire

| Function | SDF | What it does |
|---|---|---|
| `tell(cell, value, ...premises)` | `tell!` | registers the premises, adds the supported value, runs, prints a remaining contradiction |
| `retract(premise)` | `retract!` | disbelieves the premise, runs |
| `assert(premise)` | `assert!` | believes it again, runs |
| `inquire(cell)` | `inquire` | runs, then prints the strongest value, its premises and its reason |
| `getValueIn(cell)`, `getPremises(cell)` | the same | the base value and support of the strongest value |

Changing a premise's belief *wakes* the network: every cell recomputes its strongest value, and every amb propagator is alerted. Cells whose strongest value changed alert their neighbors.

`inquire`'s description is recursive. A merge reason is printed as the descriptions of the values that were merged. Block 7.1:12 shows the contradiction's two sources, each with its own premises and reason:

```text
;; contradiction:
((vega-parallax)
 (has-value (the-contradiction))
 (depends-on jrussell-etal1982 gatewood-dejonge1995)
 (because ((has-value (interval 5.7887e-7 6.2638e-7)) (depends-on jrussell-etal1982) (because i-told-you-so))
          ((has-value (interval 6.3137e-7 6.3884e-7)) (depends-on gatewood-dejonge1995) (because i-told-you-so))))
```

## 7. Porting decisions

### 7.1 The `p` and `c` tables

SDF installs its propagator constructors as global variables: `p:+`, `p:*`, `p:->`, `p:amb`, `c:+`, `c:tan`, and so on. `install-core-propagators!` redefines the `p:` variables for each new arithmetic. A JavaScript identifier cannot contain a colon, and most of these names are operator symbols. The port therefore keeps two tables keyed by the name after the prefix:

```js
p["*"](x, y, product)        // (p:* x y product)
p.amb(cell, [1, 2, 3])       // (p:amb cell '(1 2 3))
c.tan(parallax, t)           // (c:tan parallax t)
```

`installCorePropagators` refills `p` with one primitive propagator per operator of the arithmetic it is given. Constraint propagators look up `p` when they build, so they use whichever arithmetic is current, as SDF's late-bound globals do.

### 7.2 Names for cells

SDF's `define-cell` and `let-cells` are macros that take the cell's name from the variable being defined. JavaScript has no access to a variable's name, so the port passes names as strings:

```js
const [t, AU] = letCells("t", ["au", AU_IN_PARSECS]);   // (let-cells (t (AU AU-in-parsecs)) ...)
```

The book's MIT session folded symbols to lower case when it read them, so `'FGWvonStruve1837` prints as `fgwvonstruve1837`. The port writes cell and premise names as the book prints them.

`letCells` makes its cells left to right. That is also MIT's order: the macro reverses the clauses into a `let`, and MIT's interpreter evaluates the `let`'s operands right to left. The order matters (§9).

### 7.3 Mutually recursive modules

SDF's files call each other through the global environment: a cell calls the search when it finds a contradiction, the search changes premises, and premises wake every cell. The port keeps one module per SDF file and lets the imports form cycles, which ES modules allow. A cycle is safe as long as no module's top-level code calls into a module that has not been evaluated yet. In the port, top-level code only registers generic-procedure handlers on the procedures of `data-model.js`, and that module imports nothing from the cycle. `theNothing` and `theContradiction` moved from `cells.js` to `data-model.js` for this reason; `cells.js` re-exports them.

### 7.4 Aborting a run

SDF's `run` captures a continuation and binds `*abort-process*` to it. When a contradiction cannot be resolved, the search calls `abort-process` with `(contradiction cell)`. `run` returns that list, and the rest of the current round of propagators is abandoned. The port throws a tagged object instead and catches it in `run`:

```js
export function run() {
  if (!alertedPropagators("is-empty?")) {
    const token = {};
    try {
      const abort = (value) => { throw new AbortProcess(token, value); };
      lastValueOfRun = parameterize([[abortProcessParameter, abort]], runAlerted);
    } catch (e) {
      if (!(e instanceof AbortProcess) || e.token !== token) throw e;
      lastValueOfRun = e.value;
    }
  }
  return lastValueOfRun;
}
```

Outside a run, `abort-process` only records its value. This is why `tell` first sets the last value to `done`. If telling a cell causes a contradiction, the abort happens while the content is added, outside any run, and the following `run`, which has nothing to do, returns the recorded contradiction for `tell` to print.

## 8. Searching possible worlds

### 8.1 Hypotheticals and nogoods

`p:amb(cell, values)` makes one *hypothetical* premise per value and tells the cell each value on its hypothetical. Each hypothetical starts out believed. An amb of n values therefore processes n − 1 contradictions while it is being made, as each new value contradicts the ones before.

A contradiction's support is a *nogood*: a set of premises that cannot all be believed. Processing a contradiction:

1. counts it;
2. saves the nogood with each of its premises, minus that premise, discarding nogoods subsumed by smaller ones;
3. picks a nogood with the fewest hypotheticals (a stable sort, so the first such nogood) and disbelieves its first hypothetical;
4. if that nogood contains no hypothetical, aborts the run with `(contradiction cell)`.

```js
export function processContradictions(nogoods, complainingCell) {
  updateFailureCount();
  for (const nogood of nogoods) saveNogood(nogood);
  const [toDisbelieve, nogood] = choosePremiseToDisbelieve(nogoods);
  return maybeKickOut(toDisbelieve, nogood, complainingCell);
}
```

Disbelieving a premise alerts every amb. Each amb believes its first hypothetical that has no saved nogood whose premises are all believed. If every hypothetical has one, the amb itself fails: the cross product of those nogoods is a new set of nogoods, and processing it moves the blame further up.

This is *dependency-directed backtracking*. Chronological backtracking, as in chapter 5's `amb` evaluator, undoes the most recent choice. This search undoes a choice that took part in the contradiction, and the saved nogoods keep the same combination from being tried again.

### 8.2 Pythagorean triples

Block 7.5:3 searches for x, y and z in 1…10 with x² + y² = z². After each answer, `forceFailure` turns the answer's support into a nogood:

```js
const answers = pythagorean();
let result = run();
while (result === sym("done")) {
  writeString(pp(answers.map((cell) => getBaseValue(cellStrongest(cell)))).concat("\n"));
  forceFailure(answers);
  result = run();
}
```

```text
(3 4 5)
(4 3 5)
(6 8 10)
(8 6 10)
(contradiction #[cell x])
```

The port prints this exactly. The last line shows the `summarize-self` printing added in chapter 6: a cell prints as `#[cell x]`, with no hash number.

### 8.3 How the search was verified

The order in which the search finds answers, and how many contradictions it processes, depends on details the book never states:

- the order of a value set (newest first);
- the order of a premise's nogoods (`lset-adjoin` puts new ones first);
- the scheduler's queue (alerting order);
- the order of `all-cells` (newest first) and of the ambs woken by a premise change;
- the stability of the sort that chooses the strongest nogood.

SDF's `examples.scm` records MIT's results for several networks, including the contradiction counts. The port's unit tests reproduce all of them:

| Network (SDF `examples.scm`) | Answer | Contradictions: SDF | Port |
|---|---|---|---|
| killer | (2 2 4) | — | — |
| pythagorean-1 (primitive `p:*`) | (3 4 5) | 124 | 124 |
| pythagorean-2 (constraint `c:*`) | (3 4 5 9 16 25) | 172 | 172 |
| pythagorean-3 (`p:->` copies) | (4 3 5 4 3 5 16 9 25) | 160 | 160 |
| pythagorean-4 (`c:same` copies) | (4 3 5 4 3 5 16 9 25) | 160 | 160 |

Equal counts on four differently shaped networks are strong evidence that the port makes the same choices in the same order as MIT.

## 9. The multiple-dwelling count

Block 7.5:16 solves the multiple-dwelling puzzle (Baker, Cooper, Fletcher, Miller and Smith on five floors) and prints the answer and the number of contradictions processed:

| Source | Answer | Contradictions |
|---|---|---|
| the book | (3 2 4 5 1) | 106 |
| SDF `examples.scm` (in a comment) | (3 2 4 5 1) | 105 |
| the SDF workbench (`known.json`) | (3 2 4 5 1) | 135 |
| flexjs | (3 2 4 5 1) | 145 |

SDF's file comments out the check of the count: ";;; The following is too variable to test". The port's experiments locate one source of variation. The puzzle's network is made with `let-cells`, and some of those cells are told constants when they are made. Making the cells in the reverse order gives 135, the workbench's count; the workbench's Scheme engine evaluates operands left to right, so its expansion of `let-cells` makes them in reverse. The count of SDF's pythagorean-1 network is 124 in both orders, so at least that test of §8.3 cannot detect the difference.

The port keeps MIT's order and does not tune itself to the book's number. The golden harness compares the answer and leaves the count's line out of the comparison, with a note in the example file and in the harness report.

## 10. Exercise 7.1: expressions for networks

Exercise 7.1 observes that every internal cell of a network must be named, and asks for a notation in which networks are written as expressions. The book's blocks 7.1:31–33 define a Celsius–Fahrenheit converter both ways and show `ce:+`, which makes the cell for a sum and returns it. The port's answer adds `ceMinus`, `ceTimes`, `ceDivide` and `constant` in the same way:

```js
export function ceTimes(x, y) {
  const [product] = letCells("product");
  c["*"](x, y, product);
  return product;
}

cCelsiusFahrenheit2 = defineCProp("c:celsius<->fahrenheit", (celsius, fahrenheit) => {
  c["+"](ceTimes(ceDivide(constant(9), constant(5)), celsius), constant(32), fahrenheit);
});
```

The book's two blocks misprint the propagator's header as `(define-c:prop (celsius fahrenheit) ...)`, and 7.1:32 uses an undefined `thirty-two`; the port corrects both and says so. A unit test checks both versions in both directions: 100 °C gives 212 °F, and −40 °F gives −40 °C.

## 11. How the chapter is checked

| Section | Code blocks | Ported | Compared outputs | Result |
|---|---|---|---|---|
| §7.1 distances to stars | 33 | 33 | 19 | 7.1:6–9, 7.1:26, 7.1:28 exact (7 outputs); 12 inquire/tell transcripts match known.json |
| §7.2 propagation mechanism | 8 | 8 | 0 | library |
| §7.3 world views | 4 | 4 | 0 | library |
| §7.4 merging values | 9 | 9 | 0 | library |
| §7.5 searching | 17 | 17 | 2 | 7.5:3 exact; 7.5:16 answer compared, count left out |

The whole repository after this chapter:

```text
blocks: 168 ok, 134 def, 355 lib, 9 skip, 0 DIFF, 0 ERR, 0 MISS; outputs compared: 251 (1 ≈, 16 book errata, 12 on kept lines)
```

`test/unit/ch7.test.js` has 11 tests:

- parameters restored by a throw;
- SRFI 1's list-set orders;
- the printer cutoff;
- interval merging;
- Heron's square root without layers (1.4142857142857141, and 1.4142135623746899 for the iterated network);
- the layered `what-is-in` transcripts, retract and assert, and the `gjs1`/`gjs3` contradiction, all from `examples.scm`;
- the five searches of §8.3;
- `one-of` built from binary ambs;
- exercise 7.1;
- an `inquire` through a constraint propagator.

## 12. Differences from SDF, collected

| SDF | flexjs | Reason |
|---|---|---|
| global variables `p:*`, `c:tan` | tables `p["*"]`, `c.tan` | the colon; operator names |
| `define-cell`, `let-cells` take variable names | names given as strings | no access to variable names |
| symbols folded to lower case by the reader | names written in lower case | the book's printed form |
| `call/cc` escape from `run` | a tagged exception caught by `run` | no first-class continuations |
| parameters with `dynamic-wind` | `parameterize` with `finally` | the same guarantee |
| exact rationals in `mas->radians` | chapter 6's `Ratio` | the book's 17-digit outputs |
| `~=?` treats exact numbers exactly | safe integers count as exact | doubles carry no exactness |
| 7.5:16 count 106 | 145, not compared | §9 |

## 13. What the chapter shows about JavaScript as a host for SDF

Chapter 7 needed no engine change. Its control structure, a scheduler with an escape, maps onto exceptions. Its global namespace maps onto module cycles and two tables. Its macros map onto functions that take names as strings. What took care was order. The propagator system is deterministic, but its determinism lives in list operations whose order is visible only through behavior: which element `lset-adjoin` puts first, which value a fold merges first, which nogood a stable sort keeps first. Those orders decide which premise the search blames, and so the count of contradictions and the order of answers. Reproducing SDF's test counts exactly was the check that each such order had been carried over.

The one remaining difference, the multiple-dwelling count, comes from a property of Scheme that rarely matters: the order in which a combination's operands are evaluated. Here it matters, because making a cell has side effects.

## 14. Open questions and next steps

- **The book's 106.** A trace of MIT's run of 7.5:16 would locate the remaining difference. No MIT Scheme is installed in this environment.
- **The remaining exercises** (the yacht puzzle 7.5, the card game 7.7, type inference 7.8) are not ported; their blocks are not code.
- **Speed.** Every premise change re-tests every cell. Block 7.5:3's search processes 1,178 contradictions over its four answers, and the harness runs §7.5 (that search and the multiple-dwelling puzzle) in 6.8 s on QuickJS. The propagators call the arithmetic's operation procedures directly, not through the operator hook, so the speed is the library's own.

## 15. Important project files

- `flexjs/runtime/propagation/`: `cells.js`, `propagators.js`, `scheduler.js`, `data-model.js`, `support-extra.js`, `premises.js`, `reasons.js`, `value-sets.js`, `primitive-propagators.js`, `constraint-propagators.js`, `sugar.js`, `search.js`, `ui.js`, `intervals.js`, `puzzle-utilities.js`, `angles.js`, `tables.js`, `hierarchy.js`, `index.js` (2,270 lines).
- New runtime support: `flexjs/runtime/srfi-1.js`; the printer cutoff in `flexjs/runtime/print.js`. (The chapter first added a second parameters module, `runtime/parameter.js`; dd4bf31 replaced it with the existing `runtime/parameters.js`.)
- Examples: `flexjs/examples/ch7/7.1-distances-to-stars.js`, `7.1-exercises.js`, `7.2-the-propagation-mechanism.js`, `7.3-multiple-alternative-world-views.js`, `7.4-merging-values.js`, `7.5-searching-possible-worlds.js`.
- Tests: `flexjs/test/unit/ch7.test.js`.
- Ticket: `ttmp/2026/12/05/SDF-QJS-001--…/log/01-diary.md`, step 18.
- Commits: 9dc9df9 (the port), acfa7d8 and d78a286 (diary).
