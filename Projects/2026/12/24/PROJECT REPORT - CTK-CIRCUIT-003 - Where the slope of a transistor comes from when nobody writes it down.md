---
title: "Where the slope of a transistor comes from when nobody writes it down"
aliases:
  - CTK-CIRCUIT-003 report
  - Device laws in two syntaxes with derived slopes
tags: [project, project-report, compiler-toolkit, compilers, dsl, parsing, automatic-differentiation, circuit-simulation, audio]
status: active
type: project
created: 2026-12-24
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
branch: ctk/circuit-syntax
pr:
  - https://github.com/go-go-golems/compiler-toolkit/pull/142
tickets: [CTK-CIRCUIT-003, CTK-CIRCUIT-002, CTK-CIRCUIT-001]
revision: "38784cc"
---

# Where the slope of a transistor comes from when nobody writes it down

The current through a field-effect transistor follows a formula that fits on one line of a textbook. In the circuit compiler of [compiler-toolkit](https://github.com/go-go-golems/compiler-toolkit), as [PR #140](https://github.com/go-go-golems/compiler-toolkit/pull/140) introduced it, the same transistor took 24 lines. Two of them look like this:

```js
const twice = s.mul(s.mul(s.k(2), B), more);
s.name(s.add(s.mul(twice, A), t), `gm_${nm}`),
```

The notation is one reason why they are hard to read. JavaScript has no operators for the symbols of a compiler, so each `+` is a call. The other reason is what they compute. They are not part of the formula at all. They are its derivative, which somebody worked out on paper, simplified, and typed in. The compiler needs it, and nothing in the source says where it came from.

This report is about replacing those lines by the formula. It covers two syntaxes for the formula, one with infix operators and one with the lists of Scheme, and a compiler that finds the derivative itself. Each part turned out to have one difficulty that was not visible from the outside. For the syntaxes it was equality. For the derivative it was the difference between a slope of zero and no slope. For the generated code it was the order in which three factors are multiplied. And for the tests it was a result that meant "I do not know" and was read as "yes".

> [!summary] The argument in five steps
> - A circuit simulator needs each current twice: its value, and how fast it grows with each voltage. In the frequency analysis, the second number is all that counts.
> - If every value in a formula carries its slopes along, one walk over the formula gives both. Nobody writes a derivative, so none can be wrong or out of date.
> - Both syntaxes give the same tree. That makes the choice between them a matter of taste, and lets each parser check the other.
> - Derived slopes cost 2 to 12 % more operations at first. After two changes to the derivation it is 0 to 5 %, with the same number of iterations. Time has not been measured.
> - Breaking the code on purpose in 43 places showed two gaps in the tests. The first run hid one of them, because it counted a timeout as a success.

The work is ticket `CTK-CIRCUIT-003`, in [PR #142](https://github.com/go-go-golems/compiler-toolkit/pull/142) on top of PR #140, with the code at [38784cc](https://github.com/go-go-golems/compiler-toolkit/commit/38784cc). You need to be able to read JavaScript. No knowledge of electronics is assumed beyond Ohm's law.

## 1. One transistor and one resistor

A **MOSFET** is a transistor with three ends: drain, source and gate. The voltage from the gate to the source decides how much current can flow from the drain to the source. We use its simplest description, the square law. This is the text that the compiler now accepts:

```text
device M "MOSFET" (drain, source, gate) {
  param k  "size of the current"
  param Vt "threshold"
  on(v) = pos(v - Vt)^2
  I(drain, source) = k * (on(V(gate, source)) - on(V(gate, drain)))
}
```

`V(x, y)` is the voltage from one end to another, `I(x, y)` the current between them, and `pos(x)` is `x` above 0 and 0 below. The function `on` says how strongly one side conducts: not at all below the threshold, and with the square of the voltage above it. The current is the difference between the two sides.

Put the source at 0 V and the gate at 4 V. Connect the drain through 1 kΩ to a supply of 9 V. With k = 2 mA/V² and a threshold of 1.5 V, what is the voltage at the drain?

The current through the resistor and the current through the MOSFET have to be equal, and both depend on the unknown voltage. For the resistor this is a straight line. For the MOSFET it is a parabola that becomes level. A straight line would be easy to solve. **Newton's method** therefore replaces the curve by the straight line that touches it at a guess, solves that, and takes the solution as the next guess.

![](_assets/ctk-circuit-003-newton.png)

*The current through the MOSFET (blue) and through the resistor (gray). Each orange line touches the curve at one guess. Where it meets the gray line is the next guess.*

Here are the numbers. A script runs the compiler's own code on them, and [this is its full output](_assets/ctk-circuit-003-traces.txt):

```text
try 1: guess  9.000000 V, current  12.500 mA, slope  0.000 mS, next -3.500000 V
try 2: guess -3.500000 V, current -59.500 mA, slope 24.000 mS, next -0.620000 V
try 3: guess -0.620000 V, current  -6.969 mA, slope 12.480 mS, next  0.610623 V
try 4: guess  0.610623 V, current   5.361 mA, slope  7.558 mS, next  0.964566 V
try 5: guess  0.964566 V, current   7.785 mA, slope  6.142 mS, next  0.999648 V
try 6: guess  0.999648 V, current   7.998 mA, slope  6.001 mS, next  1.000000 V
```

The answer is 1 V and 8 mA. The **slope** says how many milliamperes the current grows per volt, and its unit is the millisiemens, mS.

### What happens without the slope

The slope is an ingredient of the search and not of the answer. When the guess is right, the line that touches the curve has the right current at that point, whatever its slope is. So it is tempting to think that a wrong slope only costs time. Set it to 0 and see:

```text
try 1: guess  9.000000 V, current  12.500 mA, slope 0.000 mS, next -3.500000 V
try 2: guess -3.500000 V, current -59.500 mA, slope 0.000 mS, next 68.500000 V
try 3: guess 68.500000 V, current  12.500 mA, slope 0.000 mS, next -3.500000 V
try 4: guess -3.500000 V, current -59.500 mA, slope 0.000 mS, next 68.500000 V
```

This never ends. Between the two extremes, a slope that is only a little wrong gives the right answer after a few more tries, and no test that looks at the answer will complain.

There is a second use. How much louder does an amplifier make a quiet tone? For a signal that is small enough, every curve can be replaced by its slope at the point where the circuit rests. This **small-signal analysis** never looks at the currents. A wrong slope there is a wrong result.

| Analysis | What it takes from a device | What a wrong slope does |
| --- | --- | --- |
| over time | current and slopes, at each guess | more tries, or no end |
| over frequency | slopes only, at the resting point | a wrong gain and phase |

## 2. What was written by hand

This is the main current of the JFET, another kind of field-effect transistor, before the change. The prefix `s.` is the builder: `s.mul(a, b)` makes a value of the compiled program that is the product of two others.

```js
const A = s.name(pos(s.sub(u, Vp)), `u_${nm}`);
const D = s.name(pos(s.sub(w, Vp)), `w_${nm}`);
const i = s.mul(B, s.sub(s.mul(A, A), s.mul(D, D)));
const uw = s.sub(u, w);
const more = s.add(s.k(1), s.mul(la, s.op('abs', uw)));
const li = s.mul(la, i);
const t = s.op('select', s.op('lt', uw, s.k(0)), s.neg(li), li);
const twice = s.mul(s.mul(s.k(2), B), more);
…
  s.mul(i, more),                                    // the current
  s.name(s.add(s.mul(twice, A), t), `gm_${nm}`),     // its slope with u
  s.neg(s.add(s.mul(twice, D), t)),                  // its slope with w
```

`u` is the voltage from the gate to the source, and `w` the one from the gate to the drain. The last three lines are the result: a current, and its two slopes. The names `li`, `t` and `twice` exist for the slopes alone. A better notation would have made these lines shorter, and would have kept all of them.

In the new form, the JFET's currents are these:

```text
half(v)     = pos(v - Vp)^2     # zero below pinch-off
junction(v) = Is * (exp(v / VT) - 1)

I(drain, source) = Idss / Vp^2
                 * (half(V(gate, source)) - half(V(gate, drain)))
                 * (1 + la * abs(V(drain, source)))
I(gate, source)  = junction(V(gate, source))
I(gate, drain)   = junction(V(gate, drain))
```

This can be compared with the page of the book it comes from. The rest of the report is about what has to happen so that it is enough.

## 3. A value that carries its slopes

The rules for derivatives are short. The slope of a sum is the sum of the slopes. The slope of a product `a · b` is `a′ · b + a · b′`. The slope of a function `f(a)` is the slope of `f` at `a`, times `a′`. Each rule needs only the values and the slopes of its arguments.

So a program can compute both at once. Represent every value by a pair, its number and its slopes. Begin with the voltages, whose slope with themselves is 1. Then let every operation follow its rule. When the walk over the formula reaches the end, the current is there together with its slopes. This is known as **forward-mode automatic differentiation**.

Follow the MOSFET at the solution of Section 1. The gate is at 4 V, the drain at 1 V, so the two voltages are 4 and 3.

| Part of the formula | Value | Slope with V(gate, source) | Slope with V(gate, drain) |
| --- | --- | --- | --- |
| `V(gate, source)` | 4 | 1 | none |
| `v - Vt` | 2.5 | 1 | none |
| `pos(…)^2` | 6.25 | 2 · 2.5 = 5 | none |
| `V(gate, drain)` | 3 | none | 1 |
| `pos(v - Vt)^2` | 2.25 | none | 2 · 1.5 = 3 |
| the difference | 4 | 5 | −3 |
| times `k` | 8 mA | 10 mS | −6 mS |

The last slope is the 6.000 mS that the trace shows at 1 V. Its sign is turned there, because a higher voltage at the drain makes `V(gate, drain)` smaller.

The compiler does this with symbols in place of numbers. The walk asks an **arithmetic** for each operation. One arithmetic computes with numbers, one makes values of the compiled program, and one in the tests writes text. The rules do not know which one they are working with:

```ts
mul(a: Dual<N>, b: Dual<N>): Dual<N> {
  return {
    v: this.s.mul(a.v, b.v),
    d: this.each(
      this.scaled(a.d, this.factor(b)),
      this.scaled(b.d, this.factor(a)),
      (x, y) => this.plus(x, y)
    ),
  };
}
```

`this.s` is the arithmetic, `v` the value and `d` the slopes. The code over time is made with symbols, and the slopes for the small-signal analysis are computed on numbers, from the same formula. The report on [[PROJECT REPORT - CTK-GOTO-001 - From operation meanings to threaded interpreters in compiler-toolkit|operation meanings]] uses the same technique for the instructions of an interpreter.

### None is not zero

The table says "none" where a value does not depend on a voltage, and not "0". The code has `null` there. The reason is economy: a slope that is absent needs no operations, and a sum with an absent slope is just the other one.

A slope can also be zero as a number. The MOSFET at 9 V had a slope of 0.000 mS with the drain voltage. It does depend on that voltage. It only happens not to change there.

The first prototype confused the two. It asked with `x && y` whether both slopes of a sum are there, and in JavaScript the number 0 counts as false. A slope of 0 then made the sum drop the other one. On symbols this works, since a symbol is an object, and an object is never false. All tests over time use symbols, and they passed. Three small-signal tests failed, by up to 3.5 %, because there the slopes are numbers.

The distinction has a third consequence. The small-signal kernel gets its slopes from outside, as inputs, and it must be known at compile time which ones exist. That question may only be answered by the structure of the formula. The code runs the law at 0 V, looks which slopes are `null`, and ignores all the numbers.

### Three voltages, though two are enough

The slopes are wanted for `u` and `w`. The third voltage of a device, from drain to source, is their difference. The prototype treated it so: a value with the slopes 1 and −1.

The JFET has the factor `1 + la * abs(V(drain, source))`. It depends on the third voltage only. With two slopes for each value, both were computed through the whole factor, and they differed only in their sign. Now a value carries a slope for each of the three voltages, and this factor has one. At the very end, the third is joined to the other two. With I_u, I_w and I_v for the three slopes that were carried along:

$$\frac{\partial I}{\partial u} = I_u + I_v \qquad \frac{\partial I}{\partial w} = I_w - I_v \qquad\text{because } v = u - w$$

The derivatives by hand had been organized like this all along. The variable `t` in the code of Section 2 is the slope with the third voltage, added once and subtracted once. Nothing in the source said so.

## 4. Two syntaxes and one meaning

The same MOSFET, as lists:

```scheme
(device M "MOSFET" (drain source gate)
  (param k "size of the current")
  (param Vt "threshold")
  (define (on v) (expt (pos (- v Vt)) 2))
  (current drain source
    (* k (- (on (V gate source)) (on (V gate drain))))))
```

A program for reading lists is short, and there are no questions of precedence. The infix form needs a grammar, but it looks like the books that the formulas are copied from and checked against. The ticket's first design recommended infix. The decision was to have both.

Two syntaxes are a small addition if they are only two ways to write the same thing. So the parsers do not share a meaning by agreement. They return the same tree, and everything after them sees only that.

```mermaid
flowchart LR
  I["infix text"] --> PI["infix.ts"]
  S["Scheme text"] --> PS["scheme.ts"]
  PI --> C["check.ts"]
  PS --> C
  C --> L["Law, a tree"]
  L --> D1["derive.ts with symbols"] --> K["Newton's loop"]
  L --> D2["derive.ts with numbers"] --> F["slopes at rest"]
  L --> P["print.ts"] --> T["text in either syntax"]
  style L fill:#e3effb,stroke:#257de0
```

"The same tree" needs some care in the details:

- **Lists of any length.** `(- a b c)` is `a - b - c`, which is `(a - b) - c`. The parser builds the nested form, because that is what the infix parser builds.
- **Negative numbers.** `-2` is one word in Scheme and two in the infix form. Both become a minus applied to 2.
- **Positions.** Each node knows its line and column for error messages. These differ between the two texts, so equality ignores them.

The last point reaches further than the parsers. The compiler has a cache of compiled circuits, and the law is part of its key. If the positions were in the key, the same transistor in two syntaxes would be compiled twice.

The equality is tested in two ways. All four built-in devices exist twice, in infix in the source, and in Scheme in the tests, written by hand. If a printer had made the second version, a mistake in the printer and the same mistake in the parser could cancel out. And 400 random laws are printed and read again in both syntaxes. A text needs no label. It is Scheme if the first character is a parenthesis, comments aside, since every infix law begins with a word.

### What is refused

Everything that can go wrong is found before anything is built, by one checker for both syntaxes. The messages name a position:

```text
3:26: V needs two of the ends d, s, g
3:17: an exponent cannot depend on a voltage
5:19: `Vth` is not defined here
```

One of the checks is about size. A function is written out wherever it is called. Thirty functions of which each calls the one before twice are thirty lines of text and half a billion copies. The checker counts nodes while it follows the calls, and stops at 20,000.

## 5. What the loop pays

The derivatives by hand were simplified by hand. Derived ones are not, so they cost more. Newton's loop runs two to four times for every sample of sound, 48,000 samples each second, and the slopes are inside it.

Count the operations in the loop, for the eight example circuits that contain such a device. The slopes by hand are the reference, at 0 %.

![](_assets/ctk-circuit-003-operations.png)

*Additional operations for each try of Newton's method, compared with the derivatives by hand of PR #140. The numbers belong to the final version.*

The prototype with two slopes for each value is orange, at 2 to 12 %. The third slope of Section 3 was meant to remove most of that, and the design said so. The green squares show that it did not. For the three circuits with bipolar transistors it changed nothing.

### Three factors in the wrong order

The reason shows in the smallest law that has a slope, `I = Is * exp(V / VT)`. This is what was built, one operation in each line. `VT` is 0.025693 V. "Once" marks what depends on parameters only and can be computed before the loop.

```text
once   t0 = 1 / 0.025693
loop   t1 = u * t0
loop   t2 = exp(t1)
loop   t3 = t2 * t0
loop   t4 = Is * t2          the current
loop   t5 = Is * t3          its slope
```

The slope is `Is · (exp(…) · 1/VT)`. Two of the three factors do not change in the loop, and their product could be computed before it. But the exponential was multiplied with the first of them, and the result with the second. The product of the two constants never appears, so nothing can be moved out. Each rule for derivatives had done the obvious thing. The order came from the order in which the walk goes through the formula.

A slope is therefore kept as two factors: a **still** one, made of numbers and parameters, and a **moving** one. A product multiplies the still factors with each other, and the moving factors with each other:

$$(s, m) \cdot (s', m') = (s \cdot s',\; m \cdot m')$$

They are multiplied together only when a sum needs a single number. The same law after the change:

```text
once   t0 = 1 / 0.025693
loop   t1 = u * t0
loop   t2 = exp(t1)
loop   t3 = Is * t2          the current
once   t4 = t0 * Is
loop   t5 = t4 * t2          its slope
```

This is one multiplication less in the loop, and longer formulas have more of them. It gives the blue marks in the figure: 0 to 5 % above the slopes by hand. The number of tries per sample is the same to three digits in all eight circuits. What left the loop now runs once for each block of samples. For the two pentodes that is 84 operations and not 56.

The compiler's general optimizer could also reorder products. That would change the last digits of every kernel, also of those without any device. Keeping the factors apart where they arise is a smaller change.

### What the counts do not say

A count treats an exponential like an addition, although it is about thirty of them. The vacuum tubes use `softplus`, the function ln(1 + eˣ). Its value and its slope both need an exponential, and by hand these had been two different ones. They can share one. With t = e^−|x|, the slope is t / (1 + t) for negative x, and 1 / (1 + t) otherwise. So the two circuits with tubes have as many operations as before or more, and yet their WebAssembly is 10 % smaller:

| Circuit | Operations per try | Bytes of WebAssembly |
| --- | --- | --- |
| two triodes in a row | 259 → 271 | 7,490 → 6,708 |
| two pentodes in turn | 207 → 207 | 7,041 → 6,293 |
| a pair with a mirror | 363 → 370 | 7,052 → 7,155 |
| two field-effect stages | 220 → 223 | 3,924 → 4,017 |

None of these numbers is a time. The project measures time on a machine that is reserved for it, and that has not been done for this change.

## 6. How far a guess may move

Newton's method has a difficulty that no slope can solve. The current of a junction in a transistor grows by a factor of e with every 26 mV. Where the curve is about to rise, the line that touches it is almost level, and following it leads much too far. So the compiler limits the step: it follows the current, and not the voltage, to the next guess.

For a MOSFET this rule is harmful. Let its gate jump from 0 to 5 V. The limited steps go to 0.136 V, 0.270 V, 0.405 V, and so on. It takes 51 of them to get there. Without the limit, the guess for the gate is right at once.

Before, a function in the compiler decided this from the kind of the part: tubes one way, everything else the other. A new device would have needed a change there. Now the rule belongs to the law:

- `steps junction` limits the step as described, for exponentials.
- `steps plate` is for tubes, whose current has a sharp bend a few volts above zero.
- `steps full` has no limit.

Without such a line, the law decides. If it applies `exp` to something that depends on a voltage, the steps are `junction`, else `full`. In a test with a gate that jumps every fourth sample, a MOSFET takes 2.12 tries per sample. With `steps junction` added to the same law, it takes 4.87. The voltages at the output are the same.

The settings at which the compiler tries its pivots moved into the law as well. A device is now one block of text, and the compiler has no rule that asks which of the four it is.

## 7. A device that comes with its part

A language for laws is of little use if only the four built-in devices can use it. A part of a circuit can bring its law along:

```js
const [mosfet] = parseLaws(text);
const part = {
  kind: 'M', law: mosfet, a: drain, b: source, g: gate,
  v: { k: 2e-3, Vt: 1.5 },
};
```

The alternative was a list of laws among the options of the compiler. But the function that computes the slopes at rest needs the law too, and so do the one that finds a starting point and the one that makes the cache key. Each of them would have needed the list, and could have been given a different one. In the part, there is only one.

The test for this contains a device that nobody sells. A twentieth of its main current comes from the control, so the current from the control depends on two voltages. None of the four built-in devices does that. The old small-signal kernel had no input for such a slope. Now the inputs follow from the law, and the test compares the names of those the kernel asks for with the names of those that `slopesOf` delivers.

Both this device and the MOSFET agree with the project's reference simulator, a separate program that solves the whole system anew for every try and has the currents as plain functions. The largest difference is less than one millionth of the peak over time, and less than one part in 100,000 over frequency.

## 8. How one can know that a slope is right

The reference simulator gets its slopes from differences: it computes the current at two voltages that are close together, subtracts, and divides. The tests of the derivation do the same with four points. This knows nothing about derivatives, and therefore cannot contain the same mistake as the rules. All functions of the language agree with it within 10⁻⁷, and the four devices within 10⁻⁶, at up to 300 random points each.

That check has a gap, and it took a deliberate mistake to find it.

### Forty-three mistakes

A script makes 43 changes to the code, one at a time, each in a copy. One turns a sign around, another swaps the sides of a choice, a third drops a check. For each of them it runs the tests, and reports whether any test failed. The first report ended with "43 places, 3 not noticed".

Three of the lines in it looked like this:

```text
noticed laws/arith.ts: an odd power loses a factor. By the rest: stopped after three minutes
```

"The rest" are the older, slower tests. They run only if the tests of the laws see nothing. So the tests of the laws had passed. Then the older tests were stopped by a time limit, their process returned an error, and the script took any error for a discovery. In truth nobody had noticed that `x⁴` was computed as `x³`.

The reason is in the comparison itself. If a power has a wrong value, and its slope is derived from the same wrong value, the two agree. Differences of the wrong function are the slopes of the wrong function. **A test that compares a value with its slope says nothing about the value.** Now there is a second test, which compares powers from −9 to 9 with those of JavaScript.

The second gap was the rule for steps of Section 6. The test signals are sines, and between two samples a sine moves so little that limited steps are good enough. The jumping gate was added for this.

After both, 42 of the 43 are noticed. The last one is the sign of a trial value that takes part only in the choice of pivots, in a line that this work did not change. The script now has a third word, `undecided`, for a run that was stopped, and counts it as not noticed.

### The state of the evidence

- The application has 127 tests, 25 of them new. They pass with the toolkit's internal checks off and on, on x86-64 and on AArch64.
- The older tests were not changed. They compare 24 circuits with the reference simulator, over time and over frequency, and the limits for the differences are the same as before.
- The shaders for the frequency analysis ran in a browser with software rendering, for all 24 circuits, in GLSL and in WGSL.

## 9. What it costs, and what is open

**There is more code.** The file with the laws by hand had 291 lines. The new directory has 1,436, of which 111 are the laws. Two parsers, a checker and a printer are 641 of them, and the rules for derivatives with their functions are 528. This pays off with the number of devices, and with the people who can write one without knowing the compiler.

**The small bundle grew.** One of the two files that a web page can load only runs circuits that are already compiled. It went from 14 KB to 34 KB, because it computes slopes at rest, so it needs the laws, and these are text now. The parser and the checker for the infix form come with them. A build step could turn the four laws into data.

**Time is unknown.** Whether 0 to 5 % more operations can be seen in the time per sample is the first thing to measure.

**A law describes only currents.** The capacitances inside a transistor are still parts that the circuit has to add, and so is the influence of temperature. Devices have exactly three ends.

## Rules worth keeping

- **Look for what is there twice before you improve the notation.** Three of the variables in Section 2 were there for the derivative alone.
- **Keep "absent" and "zero" apart, in the type.** The test must be `=== null`, and one case with a real zero must be computed with plain numbers.
- **When a derived form is slower than one by hand, print both.** The table of operations showed the order of the factors immediately. The design document had blamed something else.
- **Let two implementations check each other only where they are independent.** The Scheme versions of the devices are written by hand for this reason, and the slopes are compared with differences.
- **Give an inconclusive result a name of its own.** Otherwise it will be counted as one of the others.

## Where to look

All paths are below `apps/circuit` in the repository.

| File | Content |
| --- | --- |
| `src/laws/devices.ts` | the four built-in laws as text |
| `src/laws/infix.ts`, `scheme.ts` | the two parsers |
| `src/laws/check.ts` | what is refused, for both |
| `src/laws/arith.ts`, `functions.ts` | the rules for slopes |
| `src/laws/derive.ts` | the walk from a law to currents and slopes |
| `src/netlist.ts` | where a law becomes part of a circuit's equations |
| `test/slopes.test.ts` | comparison with differences, and the list of operations |
| `test/own-law.test.ts` | the MOSFET and the device that nobody sells |

The design with its decisions, the diary, and the scripts for all numbers in this report are in `ttmp/2026/12/24/CTK-CIRCUIT-003--device-laws-in-two-syntaxes-with-derived-slopes`. `CTK-CIRCUIT-002` beside it has a longer introduction to the circuit compiler for someone who is new to it.
