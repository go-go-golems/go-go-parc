---
title: Exact and floating arithmetic in a Common Lisp compiler
aliases: [CTK-CL-014]
tags: [article, project, compiler-toolkit, common-lisp, floating-point, exact-arithmetic, compiler-runtime]
status: active
type: article
created: 2026-12-15
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# Exact and floating arithmetic in a Common Lisp compiler

Evaluate the following Common Lisp expression. Each argument of `values` becomes a separate result in the same order.

```lisp
(values (= 1/10 0.1d0)
        (+ 1/10 0.1d0)
        (/ #c(1 2) #c(1 -2)))
```

The first result is `NIL`. The second is the double float `0.2d0`. The third is an exact complex number with real part −3/5 and imaginary part 4/5. The difference between the first two results determines where a compiler can safely insert a conversion. Converting the ratio `1/10` to a double while loading the arguments of `=` would silently change the first result.

CTK-CL-014 implements this part of the Common Lisp numeric system in the live compiler and runtime. The implementation supports arbitrary-precision integers within available memory, reduced rational numbers, finite single and double floats and complex numbers over those representations. It includes bit fields, integer parsing, integral quotients, conversion and elementary functions. It runs in the persistent world described in [[CTK-CL-RET3]]. The application also has a separate closed-program compiler with a restricted integer calling convention. The distinction matters when interpreting the tests at the end of this chapter.

## Values and their representations

An integer fits in an immediate word if its value is in the closed interval from $-2^{62}$ to $2^{62}-1$. Shifting the signed integer left by one reserves the low bit for distinguishing it from other words. A larger integer uses a heap handle and a sequence of limbs. The handle remains fixed when collection moves the payload.

A ratio stores two integer words. Its denominator is positive and its numerator and denominator have greatest common divisor 1. These restrictions give each nonintegral rational value a unique representation by two integers. When reduction gives a denominator of 1 the constructor returns the integer itself. Thus `(/ 4 2)` has the integer value 2. No later arithmetic operator needs to detect that a ratio with denominator 1 should be an integer.

A float stores a binary value and a format. The runtime uses binary32 for SHORT and SINGLE and binary64 for DOUBLE and LONG. JavaScript can hold a binary32 value exactly in a binary64 variable. The extra format field still matters. It determines which digits can survive the next arithmetic operation and which type a Lisp program observes.

A complex object references a real part and an imaginary part. Both parts may be rational, or both are floats in the same format. The [canonical representation rule for complex rationals](https://www.lispworks.com/documentation/HyperSpec/Body/12_aec.htm) removes the complex wrapper when the imaginary part is rational zero. An imaginary floating zero retains its format and its sign. These cases can be inspected in the live REPL.

```lisp
(values (complex 3/2 0)
        (complex 3/2 -0f0)
        (complex -2f0)
        (imagpart -2f0))
```

The four results are `3/2`, `#C(1.5f0 -0f0)`, `#C(-2f0 0f0)` and `-0f0`. The distinction in the last two results follows from two different operations. Supplying no imaginary argument to `complex` introduces positive zero. The imaginary part of a real float has the sign obtained by multiplying that float by zero.

### Where a conversion belongs

A Lisp source expression goes through syntax expansion, binding resolution, an analyzed expression tree called Core, and verified bytecode. The bytecode machine obtains the current function definition from the symbol's function cell. A primitive installed during machine construction receives the evaluated argument words. At that point the application knows both the current operation and the actual types of the arguments.

```mermaid
flowchart TD
    R[Reader and literal constructors] --> C[Core and bytecode]
    C --> M[Machine call with rooted argument words]
    M --> A[Arity and domain checks]
    A --> E[Equality and order]
    A --> B[Arithmetic]
    A --> Q[Quotient and decoding]
    E --> F[Exact fraction projection]
    B --> P[Operation-specific precision]
    Q --> P
    F --> V[Ordered result words]
    P --> V
    P --> H[Condition with original operator and operands]
    H --> D[Dynamic handlers and restarts]
```

The user-visible result is a packet of words. A packet with no elements differs from a packet containing one `NIL`. Multiple results remain observable even when a particular calling expression only needs the first one. The static optimizer can use the caller's demand when choosing how much work to perform, provided it preserves observable conditions and effects.

The modules that perform arithmetic work on a small internal representation. In the following excerpt the two integers in a fraction are the numerator and denominator. The optional imaginary part distinguishes real inputs from complex inputs with explicit floating zero.

```ts
type Fraction = readonly [n: bigint, d: bigint]
type FloatValue = { value: number, format: 'single' | 'double' }
type Real = Fraction | FloatValue
type Components = { real: Real, imag?: Real }
type Binary = '+' | '-' | '*' | '/'
```

The representation contains no Lisp heap addresses. `realValue` decodes a word after its kind has been checked. `components` decodes a number. The inverse functions `encodeReal` and `encode` construct the canonical result on the managed heap. The machine keeps the original arguments alive until the primitive publishes a result or transfers control.

## Comparing mixed numbers exactly

A finite, nonzero binary float can be written as a signed integer significand times an integer power of two. The exponent may be negative. In that case the representation also gives a fraction whose denominator is a power of two. Extracting the significand requires accounting for the hidden leading bit of a normal value, the different rule for a subnormal value, and any padding introduced by widening a single.

For the double in the opening example, this computation gives

$$
0.1_{\mathrm{binary64}} =
\frac{3602879701896397}{36028797018963968}.
$$

Multiplying the numerator by ten gives 36028797018963970. The denominator is smaller by two. It follows that the stored double is greater than one tenth. Cross multiplication with positive denominators determines that ordering using integers alone.

The real comparison procedure implements the sign of $ad-bc$ for $a/b$ and $c/d$. `TYPEP` needs this same comparison for the endpoints of numeric intervals. The expression `(typep 0.1d0 '(real (1/10) *))` is true. Parentheses around the lower endpoint make it exclusive.

A complex equality check compares both components. For this purpose a real has an implicit imaginary part of zero. The predicate `/=` tests all pairs for inequality. Testing adjacent pairs would incorrectly accept the arguments 1, 2 and 1.0. The implementation forms a key from the two reduced fractions and checks the number of distinct keys. Both signs of zero have the same mathematical key. The representation-sensitive predicate `EQL` observes float format and, in this implementation, the sign of zero. A hash table using one of these equality relations must choose its key function accordingly.

The [arithmetic contagion rule](https://www.lispworks.com/documentation/HyperSpec/Body/12_ada.htm) explains the second result of the opening example. An arithmetic operation combining the ratio with a double first converts the ratio to double. The two operands now have identical representations. The sum is the double conventionally printed as `0.2d0`. A variadic addition chooses the format for the full call before folding its arguments. For example `(+ 16777216f0 1 0d0)` returns `16777217d0`. Rounding the first partial sum to single would have lost the integer increment.

## Decimal input and one rounding decision

Let $p$ be the number of significand bits, including the implicit bit. Let $e_{min}$ be the minimum exponent of a normal number. For an exact positive rational $x$ write $e=\lfloor\log_2(x)\rfloor$. Within the representable range the spacing used for rounding is

$$
s = 2^{\max(e,e_{min})-p+1}.
$$

Below the normal range the spacing stays constant. For a single it is $2^{-149}$ and for a double it is $2^{-1074}$. The implementation obtains $e$ from integer bit lengths and an exact comparison. It does not compute a floating-point logarithm of the input.

```text
scale the numerator or denominator so that n/d represents x/s
q, r = integer quotient and remainder of n divided by d
if 2*r > d or (2*r == d and q is odd)
    q = q + 1
rounded magnitude = q*s
inexact = r != 0
```

The caller supplies the sign, checks whether rounding carried the result beyond the finite range and decides whether an inexact tiny result should signal underflow. The decimal reader first checks the order of magnitude. A token with an enormous exponent and only one significant digit cannot force a correspondingly enormous power of ten to be allocated. An all-zero mantissa can immediately return the requested sign of zero.

Consider the terminating decimal expansion of

$$
x=1+2^{-24}+2^{-54}.
$$

At one the next greater binary32 value is $1+2^{-23}$. The exact midpoint is $1+2^{-24}$. The last term of $x$ places it above that midpoint. A conversion to binary64 first loses the last term. A subsequent conversion of the resulting tie to binary32 selects 1 because its low bit is even. Direct rounding selects the next larger single.

The ticket probe constructed this decimal using integer arithmetic. Both the original host conversion and the local SBCL reader selected 1. The revised reader selected the larger single. The regression test covers the exact midpoint and decimal values on both sides. An implementation used as a reference can itself perform two roundings.

An absent precision marker or an E marker uses the dynamic variable `*READ-DEFAULT-FLOAT-FORMAT*`. The reader checks that variable when it consumes the token. A previous top-level form can therefore change the interpretation of a later one in the same input. The S, F, D and L markers select their formats explicitly. The printer emits F or D so rereading its output remains independent of changes to the default.

## Computing with two represented floats

The first implementation of the four basic operations converted both inputs to the selected precision, projected the resulting values to fractions, performed the exact operation and rounded the result. It gave a straightforward specification of the answer. It also required large integer allocations, greatest common divisor computations and bit-length calculations for ordinary arithmetic.

The revised implementation takes advantage of a restriction that was absent in decimal reading. Both operands of the floating-point operation have already been rounded to the selected precision. For double precision the four [ECMAScript Number operations](https://tc39.es/ecma262/multipage/ecmascript-data-types-and-values.html#sec-numeric-types-number-multiply) operate in the required format. For single precision the implementation performs the operation in binary64 and applies [Math.fround](https://tc39.es/ecma262/multipage/numbers-and-dates.html#sec-math.fround). This use of two formats requires an argument for each operation.

**Multiplication.** Each binary32 significand has at most 24 bits. The exact product therefore requires at most 48 bits. Even the smallest positive product of two nonzero singles lies within the normal exponent range of binary64. The product is exactly representable before the destination rounding.

**Addition and subtraction.** Align the two significands at their common low bit. For an exponent gap at most 25 the result fits within 50 bits even with a carry. For greater gaps the smaller magnitude is below the distance to the nearest possible rounding boundary around the larger magnitude. This statement must hold even immediately below a power of two, where the spacing is smaller. The intermediate binary64 rounding is too small to move such a result across a binary32 midpoint.

**Division.** Normalize the two positive significands to 24-bit integers. After bringing the quotient into the interval from one to two, the reduced denominator $b$ is less than $2^{24}$. The numerator may have been doubled. A binary32 midpoint in this interval is an odd integer divided by $2^{24}$. If the rational quotient and the midpoint differ, their distance is at least

$$
\frac{1}{b\,2^{24}} > 2^{-48}.
$$

Half a spacing in binary64 is $2^{-53}$ on this interval. The first rounding preserves the side of the midpoint. An exact tie is representable in binary64. Subnormal binary32 spacing is coarser, so it does not weaken this separation.

### Determining when an operation was inexact

The implementation signals underflow for an inexact result whose rounded magnitude is below the smallest normal value. This is an implementation choice within the [Common Lisp requirements for numeric range](https://www.lispworks.com/documentation/HyperSpec/Body/12_adc.htm). The JavaScript operation supplies its value without an inexact flag.

A sum or difference of two finite floats in a given format is an integer multiple of the least positive subnormal. If the result falls within the subnormal range, this multiple is representable. A product or quotient may require more fractional bits. The difference makes it possible to restrict the exact computation to one branch.

```text
x, y = convert both inputs to the operation's format
check a zero divisor before division
z = perform the host operation and round to the chosen format
if z is not finite
    signal overflow
if the operation is multiplication or division
    if x and y are nonzero and abs(z) is below the smallest normal
        compare z to the exact operation on the represented fractions
        signal underflow if the comparison differs
return z with its format
```

This check also detects a nonzero result rounded all the way to zero. It retains the signs returned by the host for exact zeros. Conversion of a rational source value still uses the direct rounding algorithm because the bound on the two input significands does not apply to an arbitrary fraction.

### A measured change to the implementation

The experiment compared commits `69cd3fb` and `2095bf3`. Requests `r6965` and `r6967` ran on CPU 15 of the x86-64 timing host. Each request warmed the workloads once and then executed two pairs in forward and reverse order. The pure batches moved one fraction bit through each available position over the normal exponent range, leaving out the two endpoints. This keeps scaling by 1.5 within the intended range. Each pair supplied one addition, one subtraction, one multiplication and one division.

The third batch repeatedly loaded and executed a compiled expression containing all four operations. Its 2,046 iterations equal the number of normal exponents in binary64. This test includes literal relocation, VM setup, arithmetic, boxing and collection. It measures a different cost from the two pure batches.

| Workload | Operations or loads | Original median | Revised median |
| --- | ---: | ---: | ---: |
| Single float arithmetic | 23,184 | 67.92 ms | 1.08 ms |
| Double float arithmetic | 425,152 | 1,720.41 ms | 18.20 ms |
| Instantiate and execute | 2,046 | 284.14 ms | 257.57 ms |

The checksums agreed for every paired sample. The intervals for the load test overlap. The first range was 272.96 to 343.08 ms and the second was 249.02 to 318.62 ms. There were four observations per implementation, and a sibling CPU in the second measurement showed 7.2% activity. The 9.3% reduction in median load time is a useful observation with considerable uncertainty. The large improvement in the isolated arithmetic loops cannot be applied to a complete program as a speed estimate.

The correctness check used a separate expression of the required result. It first recovered the exact rational values of both inputs, applied the existing integer and fraction operation, and rounded explicitly. The generated set included the smallest positive subnormal, the largest subnormal, the smallest normal, their neighbors, values near one, aligned and widely separated exponents, the largest finite value and both signs. The 42 inputs in each precision gave $42^2 \times 4 \times 2 = 14{,}112$ operation comparisons. Signed-zero cases required their own assertions.

## Integral quotients are pairs of results

For a real dividend $a$ and nonzero real divisor $b$, the quotient procedures return an integral quotient $q$ and a remainder $r$ related by

$$
a=qb+r.
$$

This identity alone does not specify the answer. The rules distinguish the functions.

| Procedure | Restriction on the quotient | Consequence for a nonzero remainder |
| --- | --- | --- |
| `FLOOR` | Greatest integer at most $a/b$ | Same sign as the divisor |
| `CEILING` | Least integer at least $a/b$ | Opposite sign to the divisor |
| `TRUNCATE` | Toward zero | Same sign as the dividend |
| `ROUND` | Nearest, with even ties | Magnitude at most half the divisor magnitude |

For `(round -7 2)`, truncated integer division first gives −3 with residual −1. The residual is exactly half the divisor in magnitude. The quotient is odd, so the nearest even choice is −4. The revised remainder is 1. A program that used the truncated remainder after adjusting the quotient would violate the identity. The floating variants such as `FROUND` convert the chosen integral quotient to the appropriate format. The computation of the remainder uses the mathematical integer before this conversion.

The generated comparison used both quotient signs, both divisor signs, even and odd integral parts and five residual positions in eighths. The choices 0, 3, 4, 5 and 7 distinguish exact division, the two sides of a tie, the tie and the region near the next integer. Four quotient procedures give 160 cases. Repeating the matrix with ordinary and F-prefixed quotients for rational, mixed single and mixed double inputs gives 960 packets. All matched SBCL. The driver also verified the identity by cross multiplication, checked format, and tested the sign, magnitude and tie requirements independently.

The distinction matters for garbage collection. Encoding the quotient may allocate a bignum. Encoding the remainder can allocate a numerator, a denominator and a ratio. A reference to the first result in a JavaScript local is invisible to the Lisp collector. The implementation registers every previously encoded result in a temporary heap scope before attempting the next allocation.

## Complex operations and error in a small component

For a divisor $u+iv$, multiplication of numerator and denominator by its conjugate gives

$$
\frac{x+iy}{u+iv}=\frac{xu+yv}{u^2+v^2}
  +i\frac{yu-xv}{u^2+v^2}.
$$

The opening example has $x=u=1$, $y=2$ and $v=-2$. Its real numerator is −3, its imaginary numerator is 4 and the denominator is 5. All three are integers. The same formula with floating inputs can overflow an intermediate square even if both components of the answer are finite. The complex kernel converts the represented inputs to exact fractions for the products and the norm. It rounds each finished component to its destination format. This treatment is different from evaluating a chain of separately observable Lisp multiplications and additions.

Principal values of elementary functions require more information than a magnitude. A complex argument can approach a branch cut from either side. A signed imaginary zero supplies a side where the selected function observes one. A rational argument near a branch point can pose a different problem. For example $1+2^{-61}$ rounds to 1 in binary64. Its hyperbolic arctangent is off the real axis, whereas the value at 1 is singular. The implementation retains the signed distance between the numerator and denominator when handling rational neighbors of the endpoints. In this way the branch decision survives conversion to the narrower host representation.

### Checking the reference calculation

The elementary function comparison made 2,208 calls to SBCL across 21 operations. It tested result shape, format, signs and numerical distance between corresponding components. Some calls, including real arguments to `CIS`, recur in the grid. These counts describe invocations. They do not count unique conformance cases.

The largest single-precision difference occurred in the real part of

```lisp
(log #c(1f0 -0.75f0) #c(2f0 0.5f0))
```

For these inputs define $A=\log(5/4)$, $B=\arctan(3/4)$, $C=\log(\sqrt{17}/2)$ and $D=\arctan(1/4)$. The two principal logarithms are $A-iB$ and $C+iD$. The real part of their ratio is

$$
\frac{AC-BD}{C^2+D^2}.
$$

The two products in the numerator are close. Errors in their approximations account for a larger fraction of the small difference than of the products themselves. An error stated as a number of representable spacings is measured relative to the resulting component.

For these particular inputs there is a tractable independent calculation. The identity $\log(x)=2\operatorname{atanh}((x-1)/(x+1))$ yields $A=\operatorname{atanh}(9/41)$ and $C=\operatorname{atanh}(13/21)$ by applying it to the squared magnitudes and halving the result. Both inverse hyperbolic tangents have rational series arguments of magnitude less than one. The two arctangent series have alternating signs and decreasing terms. The driver bounds the remainder of an alternating series by the first omitted term. For the positive inverse hyperbolic tangent series it bounds the tail by a geometric series.

The resulting intervals can be propagated through the numerator and denominator with exact fractions. The program then rounds the two endpoints at each precision. An interval gives a definite rounded answer only if its lower and upper endpoints round to the same value. The second control applies the same technique to the small imaginary component of `(expt #c(1 3/4) #c(-1/4 3/4))` at the corresponding input precisions.

| Control component | Precision | CTK distance to bounded result | SBCL distance to bounded result |
| --- | --- | ---: | ---: |
| Real part of `LOG` | Single | 0 | 41 |
| Imaginary part of `EXPT` | Single | 0 | 21 |
| Real part of `LOG` | Double | 16 | 34 |
| Imaginary part of `EXPT` | Double | 34 | 34 |

Each distance counts local floating-point spacings. The two single-precision disagreements favor CTK. The double-precision exponential case is especially informative. The two implementations returned the same value, and the interval calculation excludes that value as the nearest double. Equality between implementations is evidence of agreement. A separate error argument is necessary to establish correct rounding.

The implementation uses host approximations for transcendental functions. The experiment supplies local regression checks for a fixed input grid. It establishes no uniform error bound. Complete underflow classification for complex transcendental components and trigonometric reduction of arbitrary rationals beyond the finite binary64 range remain open.

## Constants, reachability and arithmetic conditions

When the first integrated implementation installed its float constants, a low-level compiled-file test failed before it could instantiate a file. Its world had a three-word heap. The test deliberately allowed space for one pair, then attempted to reconstruct a graph that also required a string. Eagerly allocating PI and 32 named float constants had consumed the budget during world construction. Other lifetime tests counted 33 live objects where they previously observed an empty heap.

The corrected value cell distinguishes a definition from its materialized word. A numeric constant is bound and immutable as soon as the world contains its definition. A boxed constant may have an initializer over host data. Its first read allocates the word, publishes it as a root and leaves the version of the definition unchanged. The collector visits an already materialized reference. It must never force a pending initializer, because that operation can allocate and begin another collection. The same requirement applies to the definition cells of a symbol that has lost its package entry.

Under this arrangement the resolver can replace a reference to `PI` with its immutable value. The quoted form `'PI` still denotes a symbol. A compiled file copies the literal graph into a different heap on load. The tests release the compiling session, force collection and instantiate the result in a second session with collection requested on every allocation.

For an arithmetic failure the original parameters must survive just as carefully. Consider a division that has completed its first step before reaching a zero divisor.

```lisp
(handler-case (/ #c(3 2) 1/2 #c(-0f0 0f0))
  (division-by-zero (c)
    (values (arithmetic-error-operation c)
            (arithmetic-error-operands c))))
```

The handler receives the operator `/` and the original three arguments. A value produced by the partial division would be the wrong first operand in this report. The arithmetic callback captures the operation and the entire argument array. At failure it constructs a Lisp list while the machine still roots those inputs. The condition mechanism described in [[CTK-CL-013]] delivers the condition before unwinding the relevant dynamic bindings. The test suite checks named restarts, cleanup effects and negative controls that would expose an operation returning normally.

## Interpreting the coverage ledger

The pinned suite contains 21,829 registrations. Earlier reviews established two disjoint groups of 800 and 866 matches. The numbers chapter contains 1,443 registrations. Its current replay compares 663 selected expressions, including 64 from the first group and 90 from the second. The union is therefore

$$
800+866+663-64-90=2{,}175.
$$

Several selected tests use reviewed helper definitions. For underflow observations the SBCL run enables the corresponding trap. The comparison records complete ordered packets with float precision, significand, exponent and the sign of zero. A weak division helper can return zero values when division unexpectedly succeeds. Ten direct condition checks and two negative controls cover that ambiguity. The generated quotient and elementary tests have their own counts outside the ledger.

Of 780 remaining registrations in the numbers chapter, 590 contain `LOOP` in the original body. Other cases depend on helpers or library operations, including sequences and type reasoning. Six names do not yet have individually verified source expressions. This difference between implemented operators and executable original programs gives a concrete priority for the next library work.

The reference run `r6969` passed 15 items including the earlier expression, expansion, recovery and ownership checks. The native checkpoint `r6985` passed all 146 scheduled items. The application ran 352 tests in each checking mode on x86-64 and AArch64. The Workbench ran 56 tests per mode on x86-64. Both application typechecks passed. The existing specialized backend still guards integer calls. The new tests supply a single, a double and a complex argument to an eligible polynomial and verify that it declines specialization and returns the same results as the general machine.

### Reproduction and source references

Paths beginning with `src/` or `test/` are relative to `apps/common-lisp/` in the `compiler-toolkit` repository. The implementation is on `ctk/common-lisp-world` at `2095bf3`. All ticket-relative paths start at `ttmp/2026/12/15/CTK-CL-014--common-lisp-numeric-tower-and-arithmetic`.

| Question | Starting files and functions |
| --- | --- |
| How does the reader round a decimal and apply the dynamic default? | `apps/common-lisp/src/world/reader.ts` at `decimal` and `Reader.bindings`, `session.ts` at `read` |
| What exact value does the machine compare? | `src/world/real.ts` at `decompose`, `asFraction` and `compare` under the application |
| Which values are retained by the collector? | `src/world/world.ts` at `Cell.get` and `Cell.reference`, `src/world/arithmetic.ts` at `encode` |
| How does the machine choose the rounding rule? | `src/world/floats.ts` at `divide`, `src/world/real.ts` at `roundTo` and `binary` |
| How are complex values evaluated? | `src/world/complex.ts` at `complexBinary`, `logarithm` and `elementary` |
| How were the error bounds obtained? | Ticket `scripts/20-bounds.lisp`, `scripts/20-complex.mjs` and `sources/complex-inverse.txt` |
| Which expressions count toward coverage? | Ticket `scripts/30-reviewed.tsv`, `sources/numbers-results.tsv` and `sources/numbers-outside.tsv` |
| What was measured on the timing host? | Ticket `scripts/03-measure.mjs`, `scripts/04-timing-report.py` and `sources/timing.csv` |

The diary records the Gate requests and the exact configuration links. The arithmetic tests in `apps/common-lisp/test/arithmetic.test.ts` are a compact entry point for changing the representation. Follow a failing expression from its result packet back to the operation-specific conversion before changing a shared constructor.
