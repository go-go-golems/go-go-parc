---
title: How Common Lisp preserves symbol identity across redefinition
aliases:
  - CTK-CL-007
  - Persistent Common Lisp worlds
tags: [article, project, compiler-toolkit, common-lisp, runtime]
status: active
type: article
created: 2026-12-14
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# How Common Lisp preserves symbol identity across redefinition

The expression `(rate rate)` contains two occurrences of the same name. In a given package both occurrences can refer to one symbol, while evaluation obtains two different values from it. The first occurrence names the function to call. The second supplies a variable's value as its argument. Changing either definition should leave the other one available. This small example determines how the Common Lisp implementation in Compiler Toolkit represents names, stores bindings and keeps objects alive.

> [!summary]
> Package lookup finds a symbol. The syntactic position of that symbol determines which binding to use. Replacing a binding changes the objects reachable through it. Separating these operations makes the effects of redefinition visible to the compiler and the garbage collector.

## From source occurrences to locations

Consider an evaluation in a fresh user package.

```lisp
(defparameter rate 10)
(defun rate (x) (+ x 1))
(values rate (rate rate))
```

The form returns two separate values, 10 and 11. A *symbol* is an object with a name. The reader, which constructs objects from the characters in the source, converts each unescaped spelling of `rate` to the name RATE under the default readtable. A *package* maps accessible names to symbol identities. Interning asks for the accessible symbol with a given name and creates one if none is available. The repeated source occurrences therefore resolve to the same object. Their different source offsets still matter for diagnostics.

A *binding* associates an identifier with a location or another meaning in an environment. A *cell* in this implementation is a mutable location whose contents may be absent. The runtime associates a global variable cell and a separate function cell with the symbol. DEFPARAMETER establishes the value and declares the name special, making its variable bindings dynamically visible. DEFUN installs a function. In the absence of a local function binding, a call through the name uses the installed function.

```mermaid
flowchart TD
  A["Operator RATE"] --> S["RATE symbol"]
  B["Argument RATE"] --> S
  S --> F["Function cell"]
  S --> V["Variable cell"]
  F --> C["Closure for (lambda (x) (+ x 1))"]
  V --> N["10"]
  C --> R["11"]
  N --> R
```

The figure shows one call. Both arrows from the symbol identify possible locations. The resolver selects the function location for the operator and the variable location for the argument. A LET binding can change the location chosen for a variable. A local function established by FLET can supply the operator independently. The language's division of variable and function namespaces is already visible before a machine instruction executes.

## Why a compilation unit cannot own every name

In the earlier closed compiler, `apps/common-lisp/src/atoms.ts` assigns numbers to symbols and emits a literal image. The compiler plans the definitions, memory layout and result decoding of a complete input together. An integer describing the third symbol in one module has meaning when interpreted with that module's literal table. Another module may assign the same number to an entirely unrelated symbol.

For interactive use the first module can return an object that survives compilation of the second. In particular a program can store a symbol, import it into another package and compare its identity with a later read. The runtime needs an owner that survives compilation units. The `World` in `apps/common-lisp/src/world/world.ts` owns packages, symbol records, root registration, a heap and the active readtable. The application keeps one world for successive evaluations in a session.

A runtime word is a signed 64-bit value represented by a TypeScript bigint. Symbol words end in binary 01. NIL and T have the fixed words 1 and 5. Other symbols receive distinct words from a monotonically increasing allocator, including uninterned symbols and symbols in different worlds. The symbol record is obtained through the world that issued the word. A word alone is unsuitable as a portable file identifier. A file loader must resolve the symbol in its destination namespace and reconstruct sharing among uninterned objects.

## A package graph with delayed conflicts

A present symbol has an entry in the package's local map. An external symbol is present and public to users of the package. A package can use another package to inherit its external names. An internal symbol is present without being exported. Inheritance is direct. When C uses B and B uses A, C only inherits A's name X through B if B exports X.

The distinction between identity and name is particularly important in a graph with several paths. If A and B export one shared X, C can use them both. If each package created its own X, C needs a decision about which identity is accessible. The [HyperSpec definition of USE-PACKAGE](https://www.lispworks.com/documentation/HyperSpec/Body/f_use_pk.htm) describes the conflict check. The [definition of EXPORT](https://www.lispworks.com/documentation/HyperSpec/Body/f_export.htm) explains why an export can require checking existing users.

```ts
const w = new World()
const a = w.makePackage('A')
const b = w.makePackage('B')
const c = w.makePackage('C').use(a).use(b)
const x = a.intern('X')
const y = b.intern('X')
a.export(x)
b.export(y)     // name conflict in C for X
```

When C first used A and B, both were empty. The first export made X accessible in C. The second export would make a different X accessible through another path. To find this conflict the implementation stores both directions of a use relationship. The reverse edge takes the export operation directly to each affected user.

```text
export(package, symbol):
    require symbol to be accessible under its own name
    for each direct user of package:
        if user shadows the name:
            continue
        previous = user.find(symbol.name)
        if previous is present and previous differs from symbol:
            report the conflict in user
    install the symbol as present
    record the name as external
```

A shadow establishes a deliberate local preference. Calling `c.shadow('X')` creates a present X when necessary, so the second export can proceed. Removing that local X would expose two inherited identities. The implementation computes the inherited candidates before removing a shadow. A shadowing import can instead choose an existing identity, replacing the local entry directly. Importing X from A does not change its home package as long as it already has one. Removing an imported mapping in C leaves the home in A intact.

One practical consequence concerns complexity. The local lookup uses a map. Inherited lookup checks the external membership of each directly used package. The work is linear in the number of direct use relationships in the worst case. Caching every inherited name would require invalidating caches on export, unexport, shadowing and changes in package use. The current implementation pays the lookup cost and retains the reverse edges needed for conflict checks. A workload involving many package imports could establish whether broader indexing is worthwhile.

## Bootstrap data and what it proves

The reference command in `CTK-CL-007/scripts/01-names.lisp` enumerates the external names of the COMMON-LISP package in SBCL 2.2.9.debian. It produced 978 names. The application carries this inventory in `src/world/names.ts`, which lets a fresh world establish the symbols without launching SBCL. COMMON-LISP-USER inherits these external names. KEYWORD interns self-valued external symbols. A fourth package, CTK, holds private syntax markers used by the reader.

A clean world can resolve the name of a standard operator whose implementation is still incomplete. The operator may have no function binding at all. Counting accessible names as implemented functions would therefore inflate a coverage report. The bootstrap inventory measures the namespace populated when the reader starts. The test suite separately exercises the behavior of installed procedures.

The public package view uses the toolkit's `Collection` class. The same implementation supplies views of compiler operations and rules. A map of canonical names provides live membership. A second map handles nicknames, so iterating the collection returns COMMON-LISP once even though CL also resolves to it. In the public API, `w.package('CL')` resolves a nickname, `w.packages().get('COMMON-LISP')` selects the canonical entry and `w.packages().describe()` returns detached data for inspection.

## Independent versions and object lifetime

A cell has a bound flag, a value and a version. Assignment or removal advances the version. A cell containing NIL is bound. Code determining whether DEFVAR should evaluate its initializer must distinguish this case from a missing binding. A future compiler that embeds an assumed global function can record its cell and version. A change in a variable of the same name does not invalidate that assumption. The current execution engine can simply load the function through the location at the time of the call.

Redefinition changes the collector's view of the program. A root is a word that the collector must treat as reachable independently of references inside the managed heap. The world maintains a set of bound cells and provides their current contents to the collector. A replaced value disappears from this set of reachable words as soon as the cell changes. A host client holding only the bigint of the former value needs a separate lifetime declaration.

```ts
const cell = w.symbol(w.intern('LABEL')).value
cell.set(w.heap.string('first'))
const old = w.retain(cell.get())
cell.set(w.heap.string('second'))
w.heap.collect()
const before = w.heap.text(old.get())  // first
const after = w.heap.text(cell.get())  // second
old.release()
```

The host handle registers a root until release. Another Lisp object may still refer to the first string. Reclamation becomes possible only after all strong references disappear. The test in `apps/common-lisp/test/world.test.ts` uses a closure with a string field, replaces it, and observes it through a weak reference. A weak reference allows observation of a live object without preventing collection. While the host retains the old closure, the weak slot still identifies it. After release and collection the weak slot contains NIL. The new closure and the independently bound variable remain readable. Clearing those cells and releasing the weak object leaves zero managed objects in that isolated test.

## Evidence and remaining decisions

The implementation in `a6eb992` adds five world tests. The first integrated Gate snapshot `8e08d625419b10d8` passed 123 Common Lisp tests in each checks mode and the workspace type check on x64. The public constructor change in `2f91345` passed 87 toolkit tests per mode, the distribution checks and QuickJS. These figures record the suites present at the time. The ticket retains both Gate outputs under `sources/`.

A world currently holds every symbol record it issues, including uninterned names. A program repeatedly generating fresh symbols can grow that host table even when the managed heap returns to its original occupancy. Tracking only live heap words would miss this cost. The next memory study should measure host symbol count and the number of reachable definitions alongside heap usage. It must include uninterned symbols in generated code and trace their bindings without letting an otherwise unreachable cycle keep its own metadata alive.

The central distinction in `(rate rate)` now extends through execution. The two occurrences map to one identity, their binding choices are independent and the lifetime of each resulting object follows the references that still reach it. These are the facts that subsequent compiler passes must preserve when they specialize a call or change how a closure is stored.

The implementation and tests are in `/home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/common-lisp`. The reproducible inventory, design and Gate records are under `ttmp/2026/12/14/CTK-CL-007--persistent-common-lisp-world-and-definition-cells`.
