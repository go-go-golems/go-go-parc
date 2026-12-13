---
title: "CTK-JS-CLASSES-001 – Compiling JavaScript classes that React can construct"
aliases: ["CTK-JS-CLASSES-001 report"]
date: 2026-12-12
created: 2026-12-12
status: active
type: project-report
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-async-await
tickets: [CTK-JS-CLASSES-001]
tags: [project, compiler-toolkit, javascript, patchos]
---

# Compiling JavaScript classes that React can construct

A React renderer can construct a component whose `render` method was compiled into CTK bytecode. For this to work, the renderer has to recognize the prototype, the base constructor has to install the props on the correct object and the method has to receive that object when React calls it. These requirements identify the boundary between host JavaScript and the CTK interpreter.

I compiled the following function body through `@go-go-golems/ctk-js/browser`. The host supplied `React` as a global and used the component returned by `HostRuntime.main()`.

```js
class Label extends React.Component {
  render() {
    return React.createElement("strong", null, this.props.name)
  }
}
return Label
```

The renderer supplied `{name: "row7"}`. Running the ticket's `scripts/02-react.mjs` against the workbench dependencies produced this result.

```text
19.3.1 <strong>row7</strong>
[ [ 'main', 1 ], [ 'f0', 1 ], [ 'Label.prototype.render', 1 ] ]
```

The counters identify three separate computations. The script wrapper defines and returns the component. The compiler-generated function `f0` evaluates the class definition. The renderer subsequently invokes the method body once. The resulting HTML establishes interoperability with server rendering. Browser mounting, updates and unmounting require a separate application test.

## Separating class evaluation from construction

A class declaration executes when control reaches it. Its computed property names can have effects. Its static fields can depend on values established by preceding static fields. Instance field expressions run later, once for each object. A compiler that evaluates every expression when it encounters the declaration would give all instances the same initial object for a field such as `rows = []`.

The frontend performs a normalization pass in `src/front/classes.ts`. It rewrites class syntax into a function that creates a class environment, registers its members and returns a constructor. The ordinary scope analyzer then assigns storage to captured variables. A field initializer becomes a function that can run later with the correct receiver. Method bodies keep their original source positions.

```text
evaluate the heritage expression
create a fresh class environment and bind its constructor
for each class element in order
    evaluate its property key
    install a method or record an initializer
run static initializers and static blocks in order
return the constructor
```

The helper that implements the environment is a known operation in the compiled program. The program refers to it through a constant descriptor. The actual host function comes from `src/classes.ts` at execution time. The generated names contain a character that cannot occur in a source identifier. A user's local variable called `state` cannot shadow the generated reference.

## The two prototype relationships

A derived class has two independent lookup paths. A method accessed on an instance may be inherited through its prototype. A static method accessed on the constructor may be inherited through the constructor's own prototype. The runtime installs both relationships before it executes the static initializers.

```mermaid
flowchart TD
  R[Row instance] -->|prototype| RP[Row.prototype]
  RP -->|prototype| IP[Item.prototype]
  C[Row constructor] -->|prototype| B[Item constructor]
  C -->|prototype property| RP
  B -->|prototype property| IP
  RP --> M[Compiled method closure]
```

Public methods are installed with non-enumerable descriptors. Public fields are defined as own data properties. This distinction is observable when a base class defines a setter for `x` and the derived class declares a field `x = 7`. Assignment would invoke the inherited setter. Defining the instance's own property leaves the inherited setter untouched. The focused test uses a setter that throws so a mistaken assignment cannot silently pass.

## Which object does super use?

An instance method has a **home object**, the prototype on which its definition was installed. It also has a **receiver**, the object provided by the call. The two can differ. Take a derived method whose entire body is `return super.render()`. Suppose the base implementation returns `this.x`.

```js
const row = new Row()
row.render.call({x: 8})
```

The lookup begins at the prototype of `Row.prototype` because that is where the derived method was defined. The result must be 8 because the call supplied a different receiver. Looking up `render` on the receiver would fail. Calling it with the base prototype as receiver would read the wrong `x`.

The frontend creates a reference with the key, receiver and class environment. The reference uses `Reflect.get` with an explicit receiver so a base getter can also read derived state. When the original expression is a call, the implementation preserves the receiver for invocation. The test also exercises an inherited static method that returns `this`. Invoking it on a further subclass returns that subclass.

## Constructing a derived instance

In a derived constructor the meaning of `this` depends on whether `super()` has succeeded. The base constructor may return a different object. The derived field initializers must use the result of that construction. A local constructor environment records the actual new target and exposes the receiver through a checked read. This environment can be captured by arrows in the constructor.

| Moment | Receiver and work |
| --- | --- |
| Before a derived `super()` | Reading the receiver raises a reference error. |
| During the base construction | `Reflect.construct` receives the argument list and the actual new target. |
| Immediately after construction | The returned object becomes the receiver and gets the derived fields. |
| End of constructor | The method can supply an object result or use the initialized receiver. |

The order test observed `key, row, before, base, field`. The computed key and static block ran during class evaluation. The remaining three effects belonged to construction. Another case returned `{n:3}` from a base constructor. The derived field `x = this.n + 1` produced an object with `n:3` and `x:4`.

## Private ownership is independent of inheritance

A private name identifies storage created by one evaluation of a class. The runtime creates weak collections in that environment. Access requires a matching receiver entry. Installing a matching public property or arranging for an object to inherit the same prototype cannot create that entry.

The example in the focused tests creates a derived object and a second object with `Object.create(Item.prototype)`. The compiled result was `row7 true true false`. The derived object inherited the public method and had the private data installed by its base. The second object lacked that data. Evaluating the same class expression twice also produced distinct private identities. A compiled method from the first evaluation rejected membership in the second.

The runtime uses the host for private storage and descriptors. User expressions in initializers, accessors, constructor bodies and methods continue through CTK. This lets a reviewer trace a wrong value either to the compiled expression or to the object selected by the host. The implementation does not claim complete class reflection or decorators. The measured example covers construction and invocation through an actual renderer.

## A correction after comparing strict methods with Node

A follow-up probe exercised a class in a script without a strict directive. CTK already gave the method the correct receiver, but a failed assignment to a frozen property could still be silently ignored. The property operation consulted the script's strictness. A class method executes in strict mode even in that script. The frontend now conveys the function's strictness to the global and property store operations. A regression test checks that writing a frozen property throws a type error and assigning an undeclared global throws a reference error.

The same comparison exposed two other cases. In `const X = class {}`, normalization had removed the class expression before the normal binding-name inference pass saw it. The generated class now retains a reference to its name literal so that pass can supply X. Optional access such as `o?.#n` also has to skip the private lookup on a null receiver. The fixes and their tests are in `383bf5a`.

## Reproducing the study

The implementation checkpoint is `1f8f908` in `compiler-toolkit` on the local branch `ctk-js-async-001/async-await`. The ticket's design, host observations and diary are under `ttmp/2026/12/12/CTK-JS-CLASSES-001--classes-inheritance-super-and-private-fields`. Paths in this article refer to `apps/js`. Run the focused examples from that directory with installed workspace dependencies.

```sh
node --conditions=ctk-source --test test/language.test.ts
TK_CHECKS=1 node --conditions=ctk-source --test test/language.test.ts
```

These tests exercise the source compiler and host interpreter exposed through `@go-go-golems/ctk-js/browser`. The measurements describe this worktree. Deploying the compiler in a PatchOS window requires updating the consumer separately.

## Related chapters

- [[PROJECT REPORT - CTK-JS-MODULES-001 How JavaScript modules share state within one window - A Technical Deep Dive|How JavaScript modules share state within one window]]
- [[PROJECT REPORT - CTK-JS-ASYNC-ITER-001 When an asynchronous loop may leave its producer - A Technical Deep Dive|When an asynchronous loop may leave its producer]]
