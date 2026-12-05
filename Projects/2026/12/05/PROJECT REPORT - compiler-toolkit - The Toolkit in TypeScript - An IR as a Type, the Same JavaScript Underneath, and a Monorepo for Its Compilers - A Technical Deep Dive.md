---
title: "compiler-toolkit in TypeScript: an IR as a type, the same JavaScript underneath, and a monorepo for its compilers"
aliases:
  - compiler-toolkit 0.2.0
  - CTK-002
  - The compiler toolkit in TypeScript
tags: [project, compilers, typescript, type-level-programming, npm, quickjs]
type: project
status: active
created: 2026-12-05
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
github: https://github.com/go-go-golems/compiler-toolkit
pr: https://github.com/go-go-golems/compiler-toolkit/pull/1
package: "@go-go-golems/compiler-toolkit"
tickets: [CTK-002]
code_revisions: [3b909aa, 8c43bd7, 3bf3246]
related:
  - "[[PROJECT REPORT - GBRV - Part 2 - Regions, a Calibrated Cycle Model, Our Own Compiler and Sound on the ESP32-P4 - Structure Before Backend, Measured on the Target - A Technical Deep Dive]]"
---

# compiler-toolkit in TypeScript: an IR as a type, the same JavaScript underneath

`@go-go-golems/compiler-toolkit` is a small library for writing compilers in JavaScript. It came out of the GBRV project, whose compiler turns Game Boy code into RV32 machine code and whose toolkit port was the first real user of the API (see [[PROJECT REPORT - GBRV - Part 2 - Regions, a Calibrated Cycle Model, Our Own Compiler and Sound on the ESP32-P4 - Structure Before Backend, Measured on the Target - A Technical Deep Dive|GBRV, part 2]]). Version 0.1.0 was published to npm earlier on 2026-12-05 (ticket CTK-001). This report covers ticket CTK-002 and its pull request, [go-go-golems/compiler-toolkit#1](https://github.com/go-go-golems/compiler-toolkit/pull/1). It makes two changes. The repository becomes an npm-workspaces monorepo, with the toolkit in `packages/toolkit` and room in `apps/` for compilers built on it. The toolkit itself becomes TypeScript, as version 0.2.0.

The second change is the subject of most of this report, because it posed a real problem. The toolkit's API is dynamic by design. A builder's methods are created from op names at run time, attributes become getters on per-op prototypes, and fragments install members on prototypes after the IR exists. Writing type annotations for the library's internals is easy. The harder task is to make *an IR that a user defines* into a type, so that a compiler written on the toolkit gets its builder calls, attribute reads and lowering cases checked. A second constraint made the work interesting: the run time must not change at all. The gb-riscv32 compiler produces byte-identical machine code over 1,728 regions of three games, and the conversion had to keep it that way.

Section 1 defines the toolkit's vocabulary with a small example. Section 2 explains why the work happened in this order: monorepo first, TypeScript second, applications third. Sections 3 to 7 are the type design: the problem, how an IR's type is represented, how builders and values are derived from it, what testing the types found, and how fragments, passes and lowerings carry types. Sections 8 and 9 cover the run time. Section 8 explains how the conversion was shown to produce the same JavaScript, and section 9 how one source tree is consumed three ways: by node directly, as a built package, and under QuickJS. Section 10 lists the validation results, section 11 the limits and open questions, and section 12 what comes next.

> [!summary]
> - **An IR's type is a single type parameter, its `Shape`, that grows with every definition call.** `tk.ir('mini')` has the shape `{ ops: { param }, value: {}, builder: {} }`; each `.op(name, spec)` returns `IR<WithOp<S, name, …>>` and each `.use(fragment)` folds the fragment's shape in. From the final shape, mapped and conditional types derive a builder with one method per op (argument count as a tuple, attributes typed), values whose attributes are typed fields, and a type guard `v.is('const')`.
> - **Testing the types found defects that the run-time tests could not see.** An intersection could not narrow `attrs` (so `Value` gained a second type parameter), a fragment's builder member returned `any` (so it now names its caller's builder with a `this` parameter), `Val<any>` collapsed to `any` (so an explicit `IsAny` branch maps it to `AnyValue`), and an attribute named like a value member was accepted by the types but refused at run time (so `.op` now rejects it in the types too).
> - **The run time is the old JavaScript, and this was demonstrated, not assumed.** Every class field is `declare`d so no JavaScript field is emitted. A script strips the types from each `.ts` file and compares its token stream with the old `.js`. It found six places where the hand conversion had changed behaviour, and all six were put back. Doc outputs are byte-identical. The gb-riscv32 compiler on the packed 0.2.0 produces identical code on all 1,728 regions, at the same speed.
> - **One source tree is consumed three ways.** Inside the monorepo, node 22.18+ runs `src/*.ts` directly through the export condition `ctk-source`. Outside it, the package resolves to `dist/` (ES2022 JavaScript and `.d.ts`). On the ESP32-P4, QuickJS runs a bundle of the stripped sources. The tests run in all three configurations, in both check modes, and are also type-checked against the published declarations.

## 1. The toolkit in one example

The toolkit's central object is an **IR**, a named set of **ops**. An op has an argument count, typed **attributes**, and optionally an `eval` lambda that gives it a meaning. A **value** is one application of an op: it has an id, its op, its argument values and its attribute values. Values live in **blocks**, blocks in **functions**, functions in a **module**. A **builder** creates values, and its methods are the IR's ops: an IR with an op `add` has a builder with a method `add`.

Here is a complete IR, a function built with it, and the function run by its `eval` lambdas:

```ts
import { tk } from '@go-go-golems/compiler-toolkit';

const Mini = tk.ir('mini')
  .use(tk.frag.cfg, tk.frag.ssa)
  .op('const', { attrs: { value: 'i32' }, eval: (_, { value }) => value })
  .op('add', { args: 2, eval: ([a, b]) => (a + b) | 0 })
  .op('mul', { args: 2, eval: ([a, b]) => Math.imul(a, b) })
  .op('shl', { args: 2, eval: ([a, b]) => a << b });

const mod = Mini.module();
mod.fn('scale', ['x'], (b, x) => {
  b.ret(b.add(b.mul(x, b.const(8)), b.const(0)));
});
mod.run('scale', [5]); // 40
```

The second line uses two **fragments**. A fragment is a reusable bundle of ops and members that an IR takes on with `.use(…)`. `tk.frag.cfg` adds blocks and the terminators `br`, `cbr` and `ret`, whose `control` lambdas drive the interpreter. `tk.frag.ssa` adds the `phi` op and the value members that phis need. Fragments are how the toolkit avoids a fixed IR: a machine-level IR, a tensor IR and an SSA IR are all `tk.ir(…)` with different fragments and ops.

The rest of the API transforms modules. **Rewrite rules** match patterns (`'add(x, const 0)'`) and build replacements. A **pass** applies rules, walks values, or runs a function over each function, and declares the **analyses** it needs (`dominators`, `loops`, user-defined ones), which are computed on demand and cached. A **lowering** maps each op of one IR to builder calls of another. A **stage graph** connects a whole compiler, from source text to assembly, as named nodes with dependencies. Every change records the pass or rule that made it, so any value can be traced back to the source position it came from.

The toolkit also has a **checks mode**, enabled with `TK_CHECKS=1`. With checks on, values, builders, IRs and analysis results are wrapped in a `Proxy` whose `get` trap throws on an unknown member, with a "did you mean" suggestion (`src/diag.ts`, `strict`). With checks off, the objects are plain and reading an unknown member gives `undefined`. The checks mode exists because the API is dynamic: without it, a misspelled op name or attribute fails silently. A large part of this report is about moving those checks from run time to compile time for code written in TypeScript.

## 2. Why a monorepo, why TypeScript, and why in that order

The conversion was requested in the middle of a different task. The user first asked to port the three languages of `compiler-workbench` (a statically typed language compiled to RV32, an index-notation tensor language compiled to CUDA, and a SQL subset compiled to physical plans) onto the toolkit, as examples. Before work started, the user changed three things. They asked for the toolkit to be TypeScript. They asked for the ports to be "full featured ports, minus the checking complexity", "more like real applications of the toolkit". And they chose a monorepo with "different packages" for the applications.

These decisions fix an order. The workbench's languages are TypeScript, about 40,000 lines across the three. Written against an untyped toolkit, the ports would either lose their types or carry `any` at every boundary with the toolkit. So the toolkit had to be typed first, and typed well enough that an application's own IR is a type. The monorepo came before both. A real compiler built on the toolkit will need toolkit changes, and in one repository such a change and the application that needs it land in the same pull request and are tested together by the same CI run. Across separate repositories, the application would have to wait for an npm release. The user's npm configuration sets `min-release-age = 7`, so a new release cannot be installed for a week.

The monorepo step (commit `3b909aa`) moved the toolkit's sources, tests, docs and scripts into `packages/toolkit` with `git mv`, made the root a private workspaces package (`"workspaces": ["packages/*", "apps/*"]`), and changed nothing else. The publish workflow now runs `npm publish` inside `packages/toolkit`. The npm trusted publisher is configured by repository, workflow file and environment, so it did not need to change. One rule was added to `AGENTS.md`: an application imports `@go-go-golems/compiler-toolkit` by name, never by a relative path into `packages/toolkit`. The applications therefore use the toolkit exactly as an outside user would, which keeps the package's public API honest.

## 3. The problem: methods that exist only at run time

To see why typing the toolkit is not a matter of annotating functions, consider how `IR.op` makes a builder method. This is the run-time code, unchanged by the conversion apart from its annotations (`packages/toolkit/src/ir.ts`):

```ts
const op = new Op(this, name, spec);
this.ops.set(name, op);
if (name !== 'param' && !(name in Builder.prototype))
  this.opsProto[name] = function (this: Builder<any>, ...a: unknown[]) {
    return this._make(op, a);
  };
```

Each op definition writes a new function onto a prototype object, `opsProto`, under the op's name. A builder is an object whose prototype chain reaches `opsProto`. Fragments add their own builder members to `builderProto`, which sits in front of `opsProto` in that chain, so a fragment member hides an op method of the same name. Attributes are handled the same way: each op gets a value prototype with one getter per attribute, so `v.value` reads `v.attrs.value`.

TypeScript's types are fixed at the point where a type is written, and nothing here is written anywhere. The set of methods on a builder depends on a sequence of calls. For an application's code to be checked, the type of `Mini` has to record every op that was defined, with its argument count and the types of its attributes. It also has to record every member every fragment added, and which of those members hide which op methods. The types have to say all this *from the outside*, without changing the run-time mechanism, because that mechanism is what the gb-riscv32 compiler runs.

This gives a precise requirement. For an IR defined by a chain of `.op` and `.use` calls:

- The builder must have one method per op. Its parameters must be the op's argument values, as a tuple of the right length (or a rest parameter for a variadic op), followed by the attributes. Its return type must be a value of that op.
- A value of a known op must have the op's attributes as typed, read-only fields, and its `kind` must be the op's name as a string literal type.
- A value of unknown op must narrow to a value of a known op through `v.is('const')`, so a pass can test and then use attributes without a cast.
- Fragment members must appear on values and builders, and a fragment builder member must hide an op method of the same name, as it does at run time.
- Misuse that the checks mode catches at run time should be a type error: a wrong argument count, an attribute of the wrong type, an op the IR does not have, a lowering case for an op the source IR lacks, a stage dependency that does not exist.

## 4. The design: an IR's type is its shape

### 4.1 One type parameter that grows

The central decision is that every IR-related class has exactly one type parameter, the IR's **shape**. A shape is a type with three parts (`packages/toolkit/src/types.ts`):

```ts
export interface Shape {
  readonly ops: OpMap;      // name → { args: number | '*', attrs: { name: AttrType }, members?: object }
  readonly value: object;   // members fragments add to every value
  readonly builder: object; // members fragments add to every builder
}
```

`IR<S>`, `Module<S>`, `Fn<S>`, `Block<S>`, `Builder<S>` and `Value<S>` all take the same `S`. The alternative, separate type parameters for ops, value members and builder members, would have given every class three parameters. Every helper signature in an application would then have to repeat all three. With one parameter, an application names its types from the IR itself, `ValueOf<typeof Mini>` or `ModuleOf<typeof Mini>`, and never writes a shape by hand.

The shape grows as the IR is defined. `.op` has three `const` type parameters, so the op's name, its attribute declaration and its argument count are inferred as literal types rather than widened to `string` and `number`:

```ts
op<const N extends string, const A extends AttrDecl = {}, const C extends number | '*' = 0>(
  name: N,
  spec: OpSpec<A, C> & { attrs?: NoReservedAttrs<A> } = {},
): IR<WithOp<S, N, { args: C; attrs: A }>> {
  // … the run-time code of section 3 …
  return this as any;
}
```

The method returns `this`, the same object. Only the type changes. `WithOp` is a plain type-level record update:

```ts
export type WithOp<S extends Shape, N extends string, D extends OpDef> = {
  ops: S['ops'] & { [K in N]: D };
  value: S['value'];
  builder: S['builder'];
};
```

`.use(...frags)` folds a tuple of fragments into the shape with a recursive conditional type. Each fragment carries its own shape as a phantom property, `declare readonly _shape: F`, which exists only in the types:

```ts
export type WithFragments<S extends Shape, Fs extends readonly unknown[]> =
  Fs extends readonly [infer H, ...infer R]
    ? WithFragments<H extends { readonly _shape: infer F extends FragShape } ? WithFragment<S, F> : S, R>
    : S;
```

### 4.2 A trace of the shape for Mini

Following the shape through the definition of `Mini` from section 1 shows what the type checker knows at each step:

| Expression | `ops` in the shape | `value` members | `builder` members |
|---|---|---|---|
| `tk.ir('mini')` | `param` (built in: a function parameter, `{ index: 'int' }`) | none | none |
| `.use(tk.frag.cfg, tk.frag.ssa)` | `param`, `br` (0 args), `cbr` (1), `ret` (1), `phi` (`'*'`) | `SsaValue` (phi members) | `br`, `cbr`, `ret` from `CfgBuilder` |
| `.op('const', { attrs: { value: 'i32' } })` | … and `const: { args: 0; attrs: { value: 'i32' } }` | unchanged | unchanged |
| `.op('add', { args: 2 })` | … and `add: { args: 2; attrs: {} }` | unchanged | unchanged |

`cfg` contributes both ops (`br`, `cbr`, `ret`) and builder members of the same names. The builder members win at run time, because they take block targets rather than plain values (`b.br(done)`), and the types follow the same rule (section 5.2). This is the shadowing that section 3 required.

One decision is not visible in the table. The attribute types are names, `'i32'`, `'str'`, `'bool?'`, rather than TypeScript types, because the run time needs them as strings to check values when checks are on. The types translate them with `AttrJs<T>`: integer types and `num` are `number`, `str` is `string`, `bool` is `boolean`, `any` is `any`, and a trailing `?` makes the attribute optional. The run time and the types therefore read the same declaration, and they cannot disagree about it.

## 5. From a shape to builders and values

### 5.1 Values of an op

A value of op `K` is the base `Value` class intersected with the fragments' value members, the op's attributes as read-only fields, its op-specific members, and a literal `kind`:

```ts
export type ValOf<S extends Shape, K extends PropertyKey> =
  IsAny<S> extends true
    ? AnyValue
    : Value<S, AttrsOf<S, K>> & S['value'] & Readonly<AttrsOf<S, K>> & DefMembers<DefOf<S, K>> & { readonly kind: K };
```

`AttrsOf<S, K>` turns the op's declaration into an object type: `{ value: 'i32' }` becomes `{ value: number }`, and `{ callee: 'str', tail: 'bool?' }` becomes `{ callee: string; tail?: boolean }`. The required keys and the optional keys are mapped separately, then flattened with a `Simplify` helper so error messages show the object and not the intersection. The `IsAny` branch and the second type argument of `Value` were both added after the test of the types failed (section 6).

`Value.is` is a type predicate over the IR's op names:

```ts
is<K extends OpNames<S>>(kind: K, attrs?: Partial<AttrsOf<S, K>>): this is ValOf<S, K>
```

A pass that walks the values of a function therefore narrows with an ordinary `if`, and a misspelled op name is a type error, not a test that is always false:

```ts
for (const v of f.values()) {
  if (v.is('const')) v.value;   // number
  v.is('cnst');                 // type error: mini has no op 'cnst'
}
```

### 5.2 Builder methods

A builder method's parameter list is built from the op's argument count and its attributes. The argument count becomes a tuple of values by a recursive type that appends one element per step until the length matches:

```ts
type Tuple<N extends number, T, R extends T[] = []> =
  number extends N ? T[] : R['length'] extends N ? R : Tuple<N, T, [...R, T]>;

export type OpArgs<S extends Shape, D> = D extends { args: infer C; attrs: infer A }
  ? C extends number
    ? [...Tuple<C, Val<S>>, ...AttrTail<A>]
    : [...Val<S>[], ...AttrTail<A>]   // args: '*'
  : never;
```

`AttrTail<A>` describes what may follow the arguments, and it encodes the run time's calling conventions for attributes:

- An op with no attributes takes nothing after its arguments.
- An op with exactly one attribute takes it either alone (`b.const(1)`) or as an object (`b.const({ value: 1 })`).
- An op with several attributes takes them as an object (`b.call(x, y, { callee: 'f' })`).
- If every attribute is optional, the tail may also be omitted.

The run time also accepts several attributes one by one after the arguments. The types do not, because a positional tuple of attributes would depend on the declaration order of an object type, which TypeScript does not guarantee. This is the only place where the types are stricter than the run time. Section 11 lists it as an open question.

The builder type is then the `Builder` class, plus one method per op except `param`, plus the fragments' builder members, with op methods of the same name as a fragment member omitted:

```ts
type OpMethods<S extends Shape> = {
  [K in Exclude<OpNames<S>, 'param'>]: (...a: OpArgs<S, S['ops'][K]>) => ValOf<S, K>;
};
export type BuilderOf<S extends Shape> =
  IsAny<S> extends true
    ? AnyBuilder
    : Builder<S> & Omit<OpMethods<S>, keyof S['builder'] | keyof Builder<S>> & S['builder'];
```

The `Omit` is what makes `cfg`'s `br(to: Block)` replace the op method `br()`. Without it, the intersection of the two signatures would be an overload, and `b.br()` with no target would type-check while failing at run time.

The test of the types records the resulting types with an `Equal` helper, which fails the type check if the two types differ, and `@ts-expect-error`, which fails the type check if the next line is *not* an error:

```ts
const b = Mini.builder();
const one = b.const(1);
expect<Equal<typeof one.value, number>>();
expect<Equal<typeof one.kind, 'const'>>();
expect<Equal<typeof one.attrs, { value: number }>>();
const c = b.call(one, two, s, { callee: 'f' });
expect<Equal<typeof c.tail, boolean | undefined>>();

// @ts-expect-error add takes two values
assert.throws(() => b.add(one), /add takes 2 args, got 1/);
// @ts-expect-error const.value is a number
assert.throws(() => b.const('1'), /const.value is i32/);
```

Each misuse line is a type error and a run-time error together. The `assert.throws` around it keeps the run-time check tested for JavaScript users, while the `@ts-expect-error` above it shows that TypeScript users get the same check without running anything.

## 6. What the test of the types found

The 27 run-time tests passed as soon as the sources type-checked, and they would have passed with any declarations at all, because a run-time test cannot observe a type. The file `test/types.test.ts` was written to test the declarations themselves. It has five tests, which cover builders, narrowing, fragments, edges, analyses, passes, lowerings and stage graphs. Its first run failed at three places, at lines 25, 31 and 83, and each failure was a defect in the design of section 5, not in the test. A fourth defect had been noticed while typing the toolkit's own generic code and was fixed when the run-time tests were converted.

### 6.1 An intersection cannot narrow a property

The first failure was `expect<Equal<typeof one.attrs, { value: number }>>()`:

```text
test/types.test.ts(25,10): error TS2344: Type 'false' does not satisfy the constraint 'true'.
```

The type of `one.attrs` was `{ [name: string]: any } & { value: number }`. The base class declared `attrs` as an open record, because a value of an unknown op can have any attributes. `ValOf` then added the op's attributes by intersection. An intersection of object types intersects the types of their common properties, so the open record remained part of `attrs`. The result was assignable in most directions and useless for checking: `one.attrs.vaule` type-checked as `any`.

The fix gives `Value` a second type parameter for its attributes, with the open record as its default:

```ts
export class Value<S extends Shape = any, A extends object = { [name: string]: any }> {
  declare attrs: A;
  // …
}
```

`ValOf` now passes `AttrsOf<S, K>` as `A`, so a narrowed value's `attrs` is exactly its op's attributes. A value that is not narrowed keeps the open record. That is the correct type for code that knows more than the type checker, such as a rewrite rule that leaves a constant in a known place (`v.arg(1).attrs.value`).

### 6.2 `Val<any>` was `any`

The defect found outside the types test concerns code that works on any IR. Inside the toolkit and in generic helpers, functions take `Fn<any>`. Their values had the type `Val<any> = Value<any> & any['value']`, and an intersection with `any` is `any`. Every value a generic pass touched was therefore untyped, and so were the parameters of lambdas inside it. A lambda parameter whose contextual type is `any` is not reported by `noImplicitAny`, so nothing flagged the loss.

The fix is an explicit test for `any` at the top of `Val`, `ValOf` and `BuilderOf`:

```ts
type IsAny<T> = 0 extends 1 & T ? true : false;
export type Val<S extends Shape> = IsAny<S> extends true ? AnyValue : Value<S> & S['value'];
export type AnyValue = Value<any> & { [member: string]: any };
```

`IsAny` works because `1 & T` is `never` for every `T` except `any`, so `0 extends 1 & T` holds only when `T` is `any`. `AnyValue` keeps the base class's members typed (`kind`, `args`, `is`, `replaceWith`, …) and allows any other member, which is what a pass over values of an unknown IR can rely on.

### 6.3 Reserved attribute names

The failure at line 31 was a test op with an attribute named `pure`. `Value` has a getter `pure`, and the per-op attribute getter shadowed it. The test was renamed, and a later test op used `name`, which failed at run time with `TypeError: op call: attr 'name' would hide the value member 'name'`. Hitting the same class of mistake twice suggested moving the check into the types. `.op` now intersects the spec's `attrs` with a mapped type that turns each reserved key into an impossible string type, whose text is the error message:

```ts
export type ReservedAttr = keyof Value<any> | 'id' | 'op' | 'args' | 'attrs' | 'uses' | 'block' | 'fn' | /* … */ 'params';
export type NoReservedAttrs<A> = {
  readonly [K in keyof A & ReservedAttr]: `'${K & string}' is a value member: name the attribute otherwise`;
};
```

An attribute `name: 'str'` must then satisfy both `'str'` and the template literal, which no string does. The type checker reports the template's text as part of its error. The run-time check in `_defineOp` (`a in Value.prototype || RESERVED.has(a)`) is unchanged. The two lists are derived the same way, `keyof Value<any>` against `Value.prototype` plus the instance fields set in the constructor, and the diary flags them as a place that needs review whenever `Value` gains a member.

### 6.4 A fragment's builder member returned `any`

The failure at line 83 was `t.cost`, where `t` came from a fragment's builder member, `b.twice(…)`. Inside the fragment, `this` is a builder of an unknown IR, so `this.add(x, x)` returned `any`, the member returned `any`, and every member read on its result type-checked. The fix is the `this` parameter of section 7.1: the member names its caller's builder type and derives the value type from it.

### 6.5 Checks mode and `@ts-expect-error`

One more failure appeared only with `TK_CHECKS=1`. Two tests contained lines such as `s.value` on an `add` value, marked `@ts-expect-error`. With checks off, the line reads `undefined` and the test continues. With checks on, the value is a proxy, and reading a member it does not have throws `mini value %2 (add) has no 'value'`. The lines became assertions guarded by `tk.checks()`. This turned out to be the better form: a line that must not type-check now also states what the run time does with it.

## 7. Fragments, passes, lowerings and stage graphs

### 7.1 A fragment builder member that returns the caller's value type

A fragment does not know which IR will use it. Its value members are typed by the object passed to `.op({ … })`, so `v.cost` after `Mini.use(cost)` has the return type of the `cost` getter. Builder members are harder. A member such as `twice(x)`, which returns `x + x`, has to return *a value of the IR whose builder it was called on*, and that IR does not exist when the fragment is written.

The solution uses a TypeScript `this` parameter. When a method declares `this: T`, `T` is inferred at each call site from the object the method is called on. A second type, `ValueOfBuilder<T>`, recovers the value type from a builder type:

```ts
export type ValueOfBuilder<T> = T extends Builder<infer S> ? Val<S> : AnyValue;

const sugar = tk.fragment('sugar').builder({
  twice<T>(this: T, x: Value): ValueOfBuilder<T> {
    return (this as AnyBuilder).add(x, x);
  },
});
const M = Mini.use(sugar);
const e = M.builder();
const two = e.twice(e.const(1)); // a value of M
```

The built-in `cfg` fragment uses the same device for its terminators: `br<T>(this: T, to: Block<any>): T` returns the builder it was called on, with its full type, so chains such as `b.br(done).at(done).ret(x)` keep every op method. The test of that chain needed a weaker equality, `Same` (each type assignable to the other), instead of `Equal`. The two builder types are equivalent but written differently, and `Equal`, which compares two deferred conditional types, distinguishes types by their written form.

Ops that a fragment defines at install time (`.define(ir => ir.op('phi', …))`) are invisible to the types, because they come from a function body. A fragment names them with a type argument, `.define<{ phi: { args: '*'; attrs: {} } }>(ir => …)`, and all built-in fragments do so.

### 7.2 Passes and analyses

A pass declares the analyses it needs. Its type parameter `N` records them, and each `.needs(…)` call extends it:

```ts
needs<M extends Record<string, AnalysisLike>>(map: M): Pass<V, N & M>
each(f: (v: V, a: Results<N>) => unknown): this
run(f: (fn: Fn<any>, a: Results<N>) => unknown): this
```

`Results<N>` maps each analysis to its result type. In `tk.pass('p').needs({ size, loops: tk.std.loops }).run((fn, a) => …)`, `a.size` is a `number`, `a.loops` is the loop forest, and `a.dominators` is a type error. With checks on, it is also a run-time error, because the pass hands its lambda a proxy that permits only the declared analyses. `fn.get(analysis)` has the analysis's result type. `tk.pass<ValueOf<typeof Mini>>(…)` gives `.each` the values of one IR. Without the type argument, `.each` sees `AnyValue`.

### 7.3 Lowerings and stage graphs

A lowering from IR `F` to IR `T` has one case per source op. Each case receives the source value narrowed to that op and a builder of the target IR:

```ts
const lower = tk.lower(Mini, RV)
  .op('const', (v, b) => b.li(v.value))          // v: a const of mini; b: a builder of rv
  .op('add', (v, b, [x, y]) => b.add(x, y));
tk.lower(Mini, RV).op('mul', () => undefined);   // type error: mini has no op 'mul'
const rv = lower.run(mod);                       // ModuleOf<typeof RV>
```

A stage graph records each node's value type as nodes are added, so `g.get('twice')` is a `number` if the node's function returns one, and a dependency on a node that does not exist yet is a type error. This is the mechanism a whole compiler is written in: source text, parse tree, IR, optimized IR, machine IR and assembly are nodes, and each node's function receives its dependencies' values with their types.

Rule bindings are the one part of the API that stays untyped. A pattern is a string (`'mul(x, const c)'`), and typing it would require parsing the string at the type level. The bindings a rule's `.to` lambda receives are therefore `any`. The builder it receives is typed, so the replacement that a rule builds is still checked.

## 8. The same JavaScript underneath

### 8.1 Why the run time had to be proven unchanged

`ir.ts` is about 1,200 lines of JavaScript, rewritten by hand as TypeScript: annotations, casts, generic parameters, and a handful of local variables introduced so that narrowing works. A type check proves that the types are consistent, not that the code does the same thing. The 27 run-time tests cover the API, but they do not cover every code path. gb-riscv32's golden check covers its compiler's use of the toolkit, and nothing else. A change in an error message, in the order of keys, or in the handling of `null` versus `undefined` could pass all of these and still change behaviour for some user.

The requirement was made concrete as follows: *after the types are stripped, each source file must be the old JavaScript file, up to differences that have been read and explained*.

### 8.2 `declare` fields

The first obstacle to that requirement is class fields. In TypeScript with an ES2022 target, a field declaration such as `id: number;` inside a class is a JavaScript class field. Node's type stripping removes the annotation and leaves `id;`, which defines an own property `id` with the value `undefined` on every instance *before the constructor body runs*. This has observable effects. It changes the order of an object's own keys. It creates properties the old code did not create when the constructor assigns them only on some paths. And an own property hides a prototype getter of the same name, which matters in a library where attributes are prototype getters.

The conversion therefore declares every field with `declare`:

```ts
export class Value<S extends Shape = any, A extends object = { [name: string]: any }> {
  declare id: number | null;
  declare op: Op;
  declare args: Val<S>[];
  declare attrs: A;
  // …
}
```

A `declare` field exists only in the types and is erased completely. The constructor's assignments are then the only place properties are created, as in the old JavaScript.

The build configuration enforces a related rule. `erasableSyntaxOnly: true` forbids TypeScript constructs that generate code (enums, namespaces, parameter properties), so every source file can be stripped to JavaScript by deleting characters, which is how both node and the QuickJS check consume it.

### 8.3 The comparison script

`ttmp/2026/12/05/CTK-002--…/scripts/01-compare-stripped.mjs` performs the comparison. For each `src/**/*.ts`, it strips the types with `node:module`'s `stripTypeScriptTypes` and tokenizes the result. It tokenizes the `.js` of the same path at a given git revision, computes the longest common subsequence of the two token streams, and prints every difference with a few tokens of context. Whitespace and comments are not tokens, so a reformatted line produces no output. Run against the monorepo commit, it prints output of this form:

```text
packages/toolkit/src/data.ts: 145 tokens before, 145 after, 0 differences
packages/toolkit/src/diag.ts: 781 tokens before, 807 after, 5 differences
  … export
    -
    + function print ( text ) { ( globalThis ) . console . log ( text ) ; } export
  … ( typeof x === 'object' )
    -
    + { const o = x ;
packages/toolkit/src/frag.ts: 1715 tokens before, 1727 after, 17 differences
  … , get edges ( ) {
    -
    + const argc = this . edgeArgc ;
  … ( at , ( at +=
    - this . edgeArgc
    + argc
```

Each remaining difference falls into one of a few explained classes:

- Import paths end in `.ts` instead of `.js`; the build rewrites them back.
- `print(text)` replaces `console.log`. The build configuration has `lib: ["es2022"]` and no Node types, so `console` is unknown to the type checker. This is deliberate: a Node-only API used in `src/` is a type error, because QuickJS on the P4 does not have Node's APIs. `print` reaches `console` through `globalThis`, which both environments have.
- Local aliases (`const argc = this.edgeArgc`, `const o = x`) exist so that a narrowed type survives across statements. They compute the same values.
- Parentheses are left behind where a stripped `as` cast stood.
- `tk` is now built as `tkObject` and then wrapped by `named`, and `index.ts` has new exports (`Op`, the classes, the types).

The script was written to confirm that the code had not changed. Its first real run showed that it had, in six places, all introduced by the hand conversion:

| Changed | What the old code did | Consequence if left |
|---|---|---|
| `describe(x)` used `String(x)` | `` `${x}` `` | a symbol printed where the old code threw |
| `op(name, spec ?? {})` | default parameter `spec = {}` | `op('x', null)` accepted instead of failing |
| `fire` called the rule's `to` as a bare function | `rule.to(…)` | `this` inside a rule's `.to` lambda lost |
| a loop's `depth: 0` in the object literal | assigned after creation | a different key order in loop objects |
| class fields as plain declarations | no fields | section 8.2 |
| `index.ts` lost the named export `TkError` | exported | an `import { TkError }` in user code breaks |

All six were put back. None was caught by the type checker or by the 27 tests, which is the reason the comparison exists. A tokenizer defect also turned up: there was no rule for a lone `=`, and a failed sticky regular-expression match resets `lastIndex` to 0, which hid the point where tokenizing stopped. The script now tracks the end position and prints any untokenized rest.

Two further checks complete the argument. `scripts/doc-outputs.ts` runs every example of the guide and prints its output. Run on the old JavaScript and on the TypeScript sources, the two outputs are byte-identical (`cmp`). And gb-riscv32's compiler, installed against the packed 0.2.0 tarball, compiles all regions of three games and compares the machine code with the golden records (section 10).

## 9. One source tree, three consumers

### 9.1 The export map

The package is consumed in three different ways, and the export map serves two of them:

```json
"exports": {
  ".": {
    "ctk-source": "./src/index.ts",
    "types": "./dist/index.d.ts",
    "default": "./dist/index.js"
  }
}
```

An export condition is a key that node, bundlers and the type checker match against a list of active conditions; the first key that matches wins. `ctk-source` is a custom condition that nothing activates by default. The toolkit's own tests activate it with `node --conditions=ctk-source`, and the type checker with `customConditions: ["ctk-source"]`. In those runs, `import { tk } from '@go-go-golems/compiler-toolkit'` resolves to `src/index.ts`, and node runs the TypeScript directly with its built-in type stripping. Any other consumer gets `dist/`.

```mermaid
flowchart LR
  src["packages/toolkit/src/*.ts"]
  subgraph dev["inside the monorepo"]
    tests["test/*.test.ts<br/>apps/*"]
  end
  subgraph pkg["the npm package"]
    js["dist/*.js<br/>(ES2022)"]
    dts["dist/*.d.ts<br/>+ maps"]
  end
  qjs["QuickJS bundle<br/>(stripped .ts)"]
  src -- "--conditions=ctk-source<br/>node type stripping" --> tests
  src -- "tsc -p tsconfig.build.json" --> js
  src -- "tsc -p tsconfig.build.json" --> dts
  src -- "stripTypeScriptTypes + bundle" --> qjs
  dts -. "tsconfig.dist.json:<br/>tests type-checked against" .-> tests
  js -. "npm run test:dist:<br/>tests run on" .-> tests
  style src fill:#e8f0ff
  style qjs fill:#fff2d8
```

### 9.2 Three TypeScript configurations

| Config | Includes | Resolves the package to | Purpose |
|---|---|---|---|
| `tsconfig.json` | `src`, `test`, `scripts` | `src/index.ts` (`ctk-source`) | `npm run check`, first step of `npm test` |
| `tsconfig.build.json` | `src` | n/a | emits `dist/`: JS, `.d.ts`, maps; no Node types, `lib: es2022` |
| `tsconfig.dist.json` | `test`, `scripts` | `dist/index.d.ts` (no custom condition) | the tests checked against the *published* declarations |

The third configuration exists because emitted declarations can lose information that the sources have. An inferred type that refers to a non-exported name, or a type that the declaration emitter has to widen, can make a test type-check against `src/` and fail against `dist/`. Type-checking the same tests against `dist/*.d.ts` is the only way to check what a user of the package actually gets. During development, the type checker's `--explainFiles` output confirmed that this configuration resolves the package to `dist/index.d.ts`.

`tsconfig.build.json` uses `rewriteRelativeImportExtensions`, which turns `import … from './ir.ts'` into `'./ir.js'` in the emitted code. The sources can then use `.ts` extensions, which node's type stripping requires, while `dist/` remains ordinary JavaScript.

### 9.3 QuickJS

The toolkit has to run under QuickJS, because the GBRV compiler runs on the ESP32-P4 itself (GBRV, part 2, section 6.4). QuickJS does not strip types. `scripts/quickjs-check.mjs` strips each `.ts` file with `stripTypeScriptTypes`, maps the package name to `src/index.ts`, and bundles a test file with its imports into one script. The script runs under the lab's `qjs-run` with `QJS_STACK=57344`, the P4's 56 KB stack.

The first bundles failed with `SyntaxError: invalid redefinition of lexical identifier` in every test. `index.ts` imports `IR` for its own use and also re-exports it with `export { IR, … } from './ir.ts'`. The bundler's new rewrite of re-exports declared the name a second time. Re-exports are now written as properties of the module's export object, which declares nothing.

### 9.4 Node versions

Node enables type stripping by default from 22.18. Node 22.15 fails at the first `.ts` import with `ERR_UNKNOWN_FILE_EXTENSION`, so the monorepo's root `engines` field requires `>=22.18`. The *package* requires only node 22, because what it runs is `dist/`. Node does not strip types inside `node_modules` at all, which means `ctk-source` has no effect for an outside user even if they set the condition. That condition is still shipped in the published `exports`; section 11 lists this.

## 10. Validation

| Check | Command | Result |
|---|---|---|
| type check (sources, tests, scripts) | `npm run check` | clean |
| tests on the sources, checks off / on | `npm test` | 32/32, 32/32 |
| build, type check against `dist/*.d.ts`, tests on `dist/`, both modes | `npm run test:dist` | clean; 32/32, 32/32 |
| QuickJS, stripped sources, both modes | `npm run test:quickjs` | blocks 4, examples 13, more 10, types 5; 0 failed |
| node 22.22.1, sources and `dist/`, both modes | `node --test` | 32/32 each |
| guide examples | `npm run doc-outputs` | byte-identical to the JS toolkit |
| packed file list | CI pack check | 85 files, 148,183 bytes; `dist/index.js`, `dist/index.d.ts`, `src/index.ts` present |
| gb-riscv32 on the packed 0.2.0 | `npm test`, `npm run golden` | 7/7; 1,728 regions, 0 differ |

The 32 tests are the 27 run-time tests from 0.1.0, now TypeScript, plus the five tests of the types. Converting the run-time tests was itself a test of the types, because they are written the way an application would be written. Their changes record what TypeScript code does differently from the JavaScript in the guide:

- An IR is extended by keeping the result of `.use` or `.extend`, because a type cannot change in place: `const M = Mini.use(cost)`, not `Mini.use(cost)` followed by use of `Mini`.
- A helper that tests a value is written as a type guard, `(v): v is ValueOfOp<typeof Mini, 'const'> => …`.
- A value obtained from a call (`v.arg(1)`) narrows only after it is bound to a name.
- A fragment's builder member that returns a value uses the `this: T` pattern of section 7.1.

The golden check ran gb-riscv32 at its `main` (`1e32fdf`) in a scratch worktree with `node_modules/@go-go-golems/compiler-toolkit` replaced by the packed 0.2.0 tarball, which resolves to `dist/index.js`. Its times, next to the published 0.1.0:

| Game | Regions | 0.1.0 | 0.2.0 |
|---|---:|---:|---:|
| Super Mario Land | 265 | 11.8 s | 11.6 s |
| Metroid II | 521 | 20.1 s | 17.2 s |
| Super Mario Land 2 | 942 | 28.3 s | 25.2 s |

The run-time code is the same, so the differences are run-to-run variation and not a speed-up. The table shows that 0.2.0 is not slower. The types cost nothing at run time, because none of them exist at run time.

CI now runs `npm test`, `npm run test:dist` and the doc outputs, and its pack check requires the `dist/` entry points. The publish workflow runs `test:dist` before `npm publish`, so a release cannot ship declarations that the tests do not type-check against.

## 11. Limits and open questions

- **Several attributes by position.** The run time accepts `b.op(x, y, attr1, attr2)`. The types accept only `b.op(x, y, { attr1, attr2 })`. Typing positional attributes would require a stable order of an object type's keys. The applications will show whether anyone wants it.
- **Untyped rule bindings.** Patterns are strings. A typed alternative would be a pattern builder (`m.mul(m.x, m.const('c'))`) instead of a string. That would be a new API, not an annotation of the existing one.
- **`ReservedAttr` and `RESERVED` are two lists.** Both are derived from `Value`'s members in the same way, but they are maintained separately.
- **`ctk-source` in the published `exports`.** It is harmless, because node does not strip types under `node_modules` and nothing sets the condition, but it is visible to every user. A `publishConfig`-time rewrite of `exports` would remove it; so far the simplicity of one `package.json` has been preferred.
- **History across the rename.** Git records several sources as deleted and added rather than renamed (`frag.js` → `frag.ts`, `index.js`, `stages.js`, `std/*.js`), because the typed files differ too much for its rename detection. `git log --follow` does not cross them, and the history of those files is at `3b909aa` and before.
- **`Equal` versus `Same`.** The strict type equality used in the types test distinguishes equivalent types written differently. Where a test compares builder types produced by different routes, it uses mutual assignability instead. That weaker check would not catch a builder that gained an extra member.

## 12. What comes next

The pull request leaves the toolkit at version 0.2.0 in `package.json`, untagged and unpublished. Publishing is a separate decision: tag `v0.2.0`, run the publish workflow as a dry run, then for real. gb-riscv32 can move to 0.2.0 once the release is older than the seven-day minimum release age.

The next work is the reason for the conversion: three compilers in `apps/`, each a private workspace package written in TypeScript against the typed toolkit, each with its own ticket.

1. **`apps/query`**: the SQL subset (`CREATE TABLE`, `STATS`, `QUERY … AS SELECT …`) compiled to logical plans, rewritten, join-ordered by a cost model, lowered to physical plans and run by an executor.
2. **`apps/tensor`**: the index-notation language (`y[i,j] = sum(k) a[i,k] * b[k,j];`) compiled through fusion and scheduling to CUDA source, with a CPU evaluator as its meaning.
3. **`apps/typed`**: the statically typed language (`function clamp(v: i32, lo: i32, hi: i32): i32 { … }`) compiled through an optimizer and a machine backend (instruction selection, register allocation, encoding) to an RV32 image, run on an emulator.

The workbench versions of these languages wrap every step in certificates and evidence. The ports leave that machinery out, as the user asked ("minus the checking complexity"), and keep the input languages and outputs whole. They will show whether the types described here work for real compilers, and they will drive the changes to the toolkit that only real compilers reveal.

## Important project docs

- Repository: `/home/manuel/code/wesen/go-go-golems/compiler-toolkit` (GitHub `go-go-golems/compiler-toolkit`).
- The guide: `packages/toolkit/docs/guide.md`, section 17 "TypeScript".
- The design document: `packages/toolkit/docs/design.md`, with a dated note under the open question on declarations.
- The types: `packages/toolkit/src/types.ts`; the classes: `packages/toolkit/src/ir.ts`; the built-in fragments' shapes: `packages/toolkit/src/frag.ts`.
- The test of the types: `packages/toolkit/test/types.test.ts`.
- The ticket: `ttmp/2026/12/05/CTK-002--the-toolkit-in-typescript-typed-sources-dist-with-declarations-tests-on-the-sources/`, with the diary `log/01-diary.md` (Steps 1–5) and the comparison script `scripts/01-compare-stripped.mjs`.
- The pull request: https://github.com/go-go-golems/compiler-toolkit/pull/1 (commits `3b909aa`, `8c43bd7`, `3bf3246`).
