---
title: "Using enumeration position for a guarded field read"
aliases: ["CTK-JS-035 report"]
type: project-report
created: 2026-12-12
date: 2026-12-12
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
worktree: /home/manuel/code/wesen/go-go-golems/compiler-toolkit-wt/js-023-v8-compare
branch: ctk-js-023/map-checks
tickets: [CTK-JS-035]
tags: [project, compiler-toolkit, react, javascript, compiler]
status: active
---

# How an enumeration position can accelerate a JavaScript property read

A React component receives properties in a JavaScript object. The constructor that prepares this object iterates over the configuration supplied by its caller. For each eligible name it reads the corresponding value. The constructor has already found the name once. Why should a second operation have to search for the same name again?

The answer depends on which facts survive from the first operation to the second. An intervening call can delete a property, replace it with a getter or assign a new value. A property that existed on the object can become visible only on its prototype. A loop index remains available throughout all these changes. Its usefulness is conditional.

> [!summary]
> CTK-JS-035 extracts a small graph connecting an enumerated key to a later read. It uses the iteration position as a candidate descriptor number. When the read executes, the runtime checks the current object, the name at that position and the property's storage kind. A failed check performs the ordinary JavaScript read. The existing calls and control flow between enumeration and reading remain in place.

## A property read with an observable dependency

Consider the following function, taken from the differential program for this experiment.

```js
function collect(o, change) {
  var out = ''
  for (var k in o) {
    change(o, k)
    out += k + '=' + o[k] + ';'
  }
  return out
}
```

The operation `change(o, k)` runs after name discovery and before value retrieval. This particular order makes the program useful for testing. A compiler that retrieves the value as soon as it finds the key can produce the wrong answer.

Suppose the initial object has one property, `a`, with value 1. If `change` assigns 7 to `o[k]`, the result must be `a=7;`. The property can keep exactly the same storage position. A successful check of that position gives permission to read the live field. A previous value of 1 is no longer useful.

Now consider a receiver with an inherited property of the same name.

```js
var parent = {a: 8}
var child = Object.create(parent)
child.a = 1
console.log(collect(child, function(o, k) { delete o[k] }))
```

The output is `a=8;`. The name was chosen while the receiver owned the property. By the time of the read, the inherited property is visible. The runtime must perform a search that can ascend the prototype chain. A second test replaces a data property with a getter. Its counter must increment exactly once.

The compiler therefore has two separate responsibilities. It must relate the read to the enumeration that produced the key. It must also establish whether a short lookup is valid at the instant the read occurs.

## How the runtime represents the lookup

A map describes an object's layout. In the runtime used by the compiler toolkit, a fast object has a descriptor array. Each descriptor records a name and details about the property. A descriptor for a field also encodes a field number and a representation. A descriptor for an accessor may identify code that has to run to compute the property value.

The generic implementation resides in `apps/js/runtime/js.rtq`. `JSGetKeyed` handles a key that is already a suitable numeric index as an element access. Otherwise, it obtains a property name and calls `GetProperty` in `runtime/objects.rtq`. That implementation handles index strings, primitives and prototype traversal. For a fast holder, `LookupOwn` uses `DescriptorLookup` from `runtime/maps.rtq`. Its ordinary search compares the requested name with the names in the holder's own descriptor range.

The array position in a loop and the descriptor number can agree. A fresh object with three enumerable string properties often has a representation like this one.

```text
Loop position    Key list       Descriptor number    Descriptor key
      0             id                  0                 id
      1             title               1                 title
      2             price               2                 price
```

Now insert a hidden property between the first two properties. JavaScript enumeration excludes that name. The property still takes a descriptor position.

```text
Loop position    Key list       Descriptor number    Descriptor key
      0             id                  0                 id
      1             title               1                 hidden
      2             price               2                 title
                                        3                 price
```

The first row is still useful. The other two positions fail an identity test and require the ordinary lookup. An element index can also precede the named properties in the enumeration list. An inherited key may have no descriptor at all on the receiver.

The key comparison takes advantage of internalization. An internalized name has a canonical representative in the JavaScript heap. Reference identity with a descriptor key suffices to prove a match. A different reference can simply take the slow path. The shortcut never returns false to JavaScript based on a failed identity test.

## Following the value through compiler representations

An intermediate representation (IR) describes a program in operations and their inputs. The JavaScript compiler first imports bytecode into Ign, then constructs typed JavaScript (TJS) and eventually lowers it to the machine-oriented Mid representation. A TJS value has a representation. A tagged value, for example, can carry a heap reference or an encoded small integer.

In static single assignment (SSA) form, every value has a unique definition. The compiler can ask which operation produced the value consumed by a property read. A loop can carry its current position by passing it into the next iteration's block as a parameter.

The historical CTK-JS-027 capture for `exports.createElement` contains the following TJS fragment. Its numbers refer to that capture only. A percent sign introduces an SSA value.

```text
%36 = runtime_call ToObject %6
%37 = runtime_call ForInEnumerate %36
...
%51 = runtime_call ForInNext %36, %10, %37
...
%66 = runtime_call JSGetKeyed %6, %51
```

The key producer is at bytecode offset 48, and the read is at 107. The intervening code checks ownership and excludes reserved React names. The list producer may now be the guarded helper described in [[PROJECT REPORT - CTK-JS-033 - Verifying a separate React SSR region|the enumeration experiment]]. The new rule works with either producer. It requires the connection between `ForInNext` and the read.

Why do `%36` and `%6` differ? The enumeration instruction operates on an object. `ToObject` returns the same receiver for an object and wraps a primitive. The compiler recognizes a single `ToObject` applied to the exact SSA operand of the read. It passes the original receiver into the new helper. For a primitive, the runtime follows its generic path using the original value.

Another read in this function has a useful negative property. A key obtained while enumerating the default properties of a component is also used to inspect the destination props object. The key belongs to one receiver and the read belongs to another. A rule that only asks whether a key came from an enumeration would include that site.

## The design of the local IR

We need to carry the receiver, original key and position together. The entire set of JavaScript operations in the loop would be excessive for this task. Three domain operations suffice.

| Operation | Inputs | Meaning |
|---|---|---|
| `next` | holder, position, list | Bind the name already produced by `ForInNext` |
| `read` | receiver, name | Read an item using the ordinary keyed operation |
| `checked_read` | receiver, name, position | Try the position and retain generic lookup on a miss |

The IR in `apps/js/src/ssr-indexed.ts` uses `tk.ir` and `tk.frag.cfg`. The latter supplies control-flow operations including return. Each domain operation declares a call effect. The verifier must account for the fact that executing any of these operations again could be observable.

The graph is a dependency slice. It records which values are connected. It omits instructions between the two operations, so it cannot authorize moving either operation through those instructions.

```text
Existing TJS                           Private Indexed function

ForInNext(holder, pos, list)           key = next(o, i, list)
            |                                      |
      effectful code                               |
            |                                      v
JSGetKeyed(receiver, key)              result = read(o, key)
                                                   |
                                                   v
                                       result = checked_read(o, key, i)
                                                   |
                +----------------------------------+
                v
SSRGetEnumerated(receiver, key, pos)
```

The toolkit rule uses a repeated pattern variable.

```ts
.match('read(o, key@next(o, i, list))')
.to(({ o, key, i }, b) => b.checked_read(o, key, i))
```

Both occurrences of `o` must bind to the same value. The extractor supplies a separate parameter when the original read has a different receiver. The `key@` binding preserves the entire result of `next`. The replacement can refer to this already computed name. A second execution of `next` could observe a deletion and produce a different result.

The projection check requires one `next`, one `checked_read` and a return of that read. It also checks that the receiver, key and position belong to that same next instruction. Ordinary SSA verification ensures each input is available at the use. A valid input from a different loop would pass that structural check. The project-specific verifier states the stronger relation.

Only the original read is replaced in TJS. The replacement explicitly copies the source location. The toolkit records the replaced read as its origin. The original producer, its users, the intervening JavaScript calls and the enclosing control flow remain in the program.

## A guard with a narrow lifetime

The runtime helper `SSRGetEnumerated` in `apps/js/runtime/ssr-indexed.rtq` implements the semantic operation. Its central decision can be written as follows.

```text
if receiver is a JSObject and position is a small integer
    map = receiver's current map
    i = integer value of position
    if map uses fast properties and 0 <= i < map.ownDescriptors
        if descriptor[i].key is the requested key
            details = descriptor[i].details
            if this is a data field
                return LoadField(receiver, details)
return JSGetKeyed(receiver, key)
```

No proof survives from one read to the next. The descriptor number is never treated as a byte address. `LoadField` interprets the field number in the current object layout. It reads either the in-object slot or the external property array. A mutable double field can be stored in a private numeric box. Exposing that box would let a later write change an earlier JavaScript value. The existing field loader converts it to a JavaScript number with the required semantics.

An object in dictionary mode, a missing own property, an accessor or an incorrect position all select the same fallback. The generic implementation already handles conversion and prototype traversal. A user getter can throw, so the runtime checker must propagate the helper's ability to throw into the JavaScript compiler.

## Why some hot sites have to wait

The original CTK-JS-030 profile recorded 13,542 calls to `JSGetKeyed` from `pushStartGenericElement` and 12,024 from `exports.createElement`. These are historical costs. The number of matching runtime calls does not tell us how many TJS sites meet the transformation's contract.

At offset 66 in the archived `pushStartGenericElement` graph a speculative `keyed_load` carries a bailout state. A bailout transfers control to a generic continuation if an assumption fails. The load-elimination pass in `apps/js/src/maps.ts` has already assumed that this particular load cannot invoke arbitrary JavaScript and then continue in the speculative region. A getter on the new miss path would undermine that assumption.

The current pass therefore accepts a direct `JSGetKeyed` runtime call or a non-bailing two-operand `keyed_load` with a directly visible `ForInNext` key. A block parameter in a resumed generic region also falls outside the rule. The compiler would have to establish the key and index pairing on incoming control-flow edges before using such a key.

## Reproducing the local checks

In the compiler worktree, the ticket lives under `ttmp/2026/12/12`. These two commands require the workspace packages and Node.

```sh
T=ttmp/2026/12/12/CTK-JS-035--enumeration-and-indexed-access
TK_CHECKS=1 node --conditions=ctk-source "$T/scripts/01-indexed.mjs"
node "$T/scripts/case.js"
```

The first command checks both eligible read forms, an ineligible receiver, source attribution and a repeat application of the selector. The second runs the JavaScript oracle. Its output includes the getter count.

```text
a=1;b=2.5;c=x;
a=7;
a=8;
a=3; 1
7=4;z=5;
0=x;1=y;
```

For the application measurement, `compileWhole` receives `ssrEnumeration: "separate"` on both sides. Only the candidate adds `ssrExperiments: ["indexed"]`. A selected site is a static property of the compiler graph. Calls to the helper are a dynamic property of execution. The work of the shortcut is most directly visible in the outgoing edges from that helper to `LoadField` and `JSGetKeyed` when those calls survive inlining.

## Measured result for the six-render workload

The native comparison uses the pinned React SSR program and training profile from CTK-JS-023. Both builds selected the separate enumeration implementation from CTK-JS-033. The experimental build alone also enabled `ssrExperiments: ["indexed"]`. Each printed Node's length and checksum, `51078 891038458`.

| Measurement | Baseline | indexed |
|---|---:|---:|
| Callgrind instructions | 432,447,193 | 429,905,960 |
| Shared object bytes | 2,896,952 | 2,897,032 |

The change in executed instructions was **-0.59%**. Callgrind counts work performed under instrumentation. This experiment does not measure elapsed time. The compiler ticket tree under `ttmp/2026/12/12` contains the shared reproduction scripts in CTK-JS-035. Its `sources` directory records the cost comparison and caller edges.

The pass selected 14 static reads. During six renders `exports.createElement` made 10,824 calls to `SSRGetEnumerated` and the same number to `LoadField` through it. Its remaining ordinary keyed calls numbered 1,200. The dynamic calls through the specialized helper all reached the field loader. This is a property of the measured workload. The mutation and inherited-property cases deliberately require the fallback.

The other large caller illustrates why this is a modest result. `pushStartGenericElement` still made 13,542 calls to `JSGetKeyed`. Its speculative path can use a bailout to retain facts across the access. A runtime fallback that calls a getter could invalidate those facts. Improving this site requires retaining its original bailout semantics when a descriptor check misses. Widening the pattern matcher alone would be unsafe.

## What the shared compiler should provide

The little IR demonstrates a useful boundary. The toolkit already supplies a rule language with repeated bindings, the SSA verifier and origin tracking. The JavaScript project supplies the reason an identity wrapper can be normalized and the conditions under which a field is readable. The existing Mid instruction set can express the result as a normal call.

A direct TJS matcher could make the same local decision with less graph construction. The stronger case for a separate IR is the ability to state and test a relationship independently of a larger graph. If more forms of enumeration are added, the same verifier could check reconstructions that cross block parameters or guard failures.

The current difficulty is recovering the high-level call contract. A TJS `runtime_call` carries a string naming the builtin, and several operations are registered dynamically. A small typed accessor inside the JavaScript project could identify the receiver, key, position and permitted miss behavior. Both this experiment and the earlier enumeration pass would use it. A new shared Mid operation would arrive too late to recover that information.

A further experiment should begin with a concrete omitted case. For example, can the compiler show that the key and position entering a generic continuation originate from the same enumeration on every predecessor? Any implementation needs an answer for ambiguous incoming edges and an explicit policy for getters. These are the conditions that determine whether retaining richer semantics in a local graph pays for its additional complexity.


## Combined result

The four individually favorable options, `indexed`, `dispatch`, `output` and `scan`, together executed 377,307,951 instructions. This was a 12.75% reduction from the measured baseline. The shared object grew by 224 bytes. The props option remained off because the isolated experiment brought back generic equality calls at a hot rendering site. See [[PROJECT REPORT - CTK-JS-036 - When removing a props store invalidates a layout prediction|the props study]] for the relationship between a private write and a representation assumption.
