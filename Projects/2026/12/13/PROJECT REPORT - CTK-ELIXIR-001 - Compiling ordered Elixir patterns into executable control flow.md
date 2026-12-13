---
title: "Compiling ordered Elixir patterns into executable control flow"
aliases: ["CTK-ELIXIR-001 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-ELIXIR-001]
tags: [project, compiler-toolkit, elixir, pattern-matching, control-flow, ssa]
status: complete
---

# Compiling ordered Elixir patterns into executable control flow

What happens when a list matches a function clause but the clause’s guard fails? Consider a function that sums the integers in a list and skips every other element.

```elixir
def sum([], acc), do: acc
def sum([h | t], acc) when is_integer(h), do: sum(t, acc + h)
def sum([_ | t], acc), do: sum(t, acc)
```

For `sum([2, :skip, 5], 0)` the answer is 7. On the second iteration, matching the middle clause binds `h` to `:skip` and `t` to `[5]`. Testing `is_integer(h)` fails. The last clause must see `[:skip, 5]`. If the compiler has already replaced the argument with its tail, the last clause consumes 5 and the program returns 2.

This example exercises three independent parts of a compiler. The frontend must preserve clause order. The intermediate representation must describe both successful and unsuccessful transfers of control. The execution engine must evaluate a projection such as the head of a list only after it knows that the value has a head. The Elixir frontend in Compiler Toolkit (CTK) implements all three for a sequential subset of the language.

## Where the Elixir parser stops

A source parser knows how to distinguish a cons pattern from an ordinary list literal and how to associate a guard with a clause. The parser alone cannot decide how a compiler should transfer control after a guard fails. Keeping those responsibilities separate lets us examine the translation without depending on a particular implementation of the Elixir virtual machine.

The Node entry in `apps/elixir/src/node.ts` invokes a small Elixir program. The program calls `Code.string_to_quoted!` with column information and a literal encoder. The encoder preserves the locations of literals as well as calls. The program then normalizes the quoted syntax into a module name, source filename and ordered collection of clauses. Parsing the source does not load the module or run its functions. A separate test script loads the trusted example to obtain reference results.

The normalized module is plain data. The file `apps/elixir/examples/demo.json` is one such module. A reader who has the file can build and execute the intermediate representation without installing the Elixir parser. This boundary makes it possible to retain the source locations while running the rest of the compiler in a JavaScript environment.

```mermaid
flowchart TD
  Text[Elixir source] --> Parse[Quoted syntax with positions]
  Parse --> Rows[Normalized clauses]
  Saved[Saved module] --> Rows
  Rows --> Lower[Ordered pattern compiler]
  Lower --> Ex[Ex functions and blocks]
  Ex --> Verify[SSA verification]
  Verify --> Eval[Operation evaluation]
  Verify --> Inspect[Decision and Ex snapshots]
```

The supported language consists of a module with local functions identified by name and arity, including private definitions. A body can use fresh bindings, local calls, integer arithmetic, atoms, tuples, proper lists and case expressions. Guards include integer and atom tests, strict equality and conjunction. There is no general macro expander, process scheduler or OTP runtime in this path. A parser accepting a form therefore establishes only that it can construct its syntax.

## From a function name to a graph

The compiler groups definitions by name and number of arguments. The function `inc/0` and the function `inc/1` have separate entries even though they have the same spelling. Within a group, the original order determines which clause gets the first opportunity to match. A local call can name a private definition. The public `run` entry checks visibility before invoking a function.

The intermediate representation is called Ex. Each function consists of basic blocks. A basic block contains a sequence of operations followed by a transfer of control, such as a conditional branch or return. A value defined in one block may be used later when its definition is guaranteed to have executed on every path to the use. Compiler writers call this property dominance. With one definition per value, the representation is in static single assignment form, abbreviated SSA.

Ex uses the toolkit’s edge fragment. It supplies operations for passing values along edges to parameters of a destination block. The first block created by the matcher is named `match`. It has one parameter for each argument of the function. The relevant code in `apps/elixir/src/compiler.ts` is short.

```ts
const header = b.block('match');
loc(rows[0]);
const params = b.params(header, args.length);
b.jump(header.to(...args)).at(header);
```

These parameters give all clauses a common set of inputs. The original entry supplies the initial arguments. A recursive step can supply a different pair of values on a later edge. Failed attempts within a single step continue to use the same parameters. This is the distinction that preserves the 5 in our opening example.

## A matching row has one failure destination

A clause can make many tests. A tuple pattern may require a shape check, a test of a literal field and a comparison with a value bound earlier in the same row. A guard adds further tests. Each failure has the same consequence for clause selection. Continue at the following row with the original subject.

The compiler constructs a small closure for each row. The first refutable test allocates the failure block. Later tests in that row reuse it. Each successful test creates a fresh continuation where the new fact holds. The following excerpt omits only the recording of display text.

```ts
let failure: Block | undefined;
const check: Check = (test, reason) => {
  const pass = b.block();
  failure ??= b.block();
  b.br(test, pass.to(), failure.to()).at(pass);
};
```

An unconditional variable pattern can succeed without allocating a failure block. At the end of that row the compiler can stop considering subsequent clauses. When a test is necessary, the compiler emits the body on the success path and moves the insertion point to the shared failure block before processing the next row.

A cons pattern illustrates the importance of instruction order. First emit `is_cons(value)`. Only on the success edge may the compiler emit `head(value)` and `tail(value)`. For a tuple of three items, test its kind and arity before projecting any of the three fields. A malformed projection would raise a host error for an input that should have reached a later clause. The source program allows an atom, a tuple or a list at this point. A projection becomes valid because of the branch.

The following diagram simplifies the graph of `sum/2` by combining projections with the subsequent tests. The two cons checks belong to different rows. Eliminating a redundant check would require a proof about every incoming path to the later row.

```mermaid
flowchart TD
  Begin[Entry] --> M[match xs and acc]
  M --> E{Empty list?}
  E -->|yes| Return[Return acc]
  E -->|no| C{Cons?}
  C -->|yes| I{Integer head?}
  I -->|yes| A[Compute tail and acc plus head]
  A --> M
  I -->|no| D{Cons in last row?}
  C -->|no| D
  D -->|yes| B[Compute tail and unchanged acc]
  B --> M
  D -->|no| F[FunctionClauseError]
```

Reading this graph from the input to the output gives a compact execution trace. Each row in the table is one arrival at `match`.

| List | Accumulator | Selected clause | Result of this step |
|---|---:|---|---|
| `[2, :skip, 5]` | 0 | Second | Pass `[:skip, 5]` and 2 |
| `[:skip, 5]` | 2 | Third | Pass `[5]` and 2 |
| `[5]` | 2 | Second | Pass `[]` and 7 |
| `[]` | 7 | First | Return 7 |

Two observations follow from the structure. The sum graph has two parameters at its header and three incoming edges, one from entry and two from recursive branches. It contains no operation that calls `sum/2`. Both facts are checked in `test/frontend.test.ts`. A program returning 7 by recursively using the JavaScript stack could pass the numerical test while failing both structural checks.

## Binding, equality and the lifetime of a name

The pattern `{x, x}` means that the two fields must be structurally equal. The first occurrence creates a binding in the current row. When the second occurrence is compiled, the binding already exists. The compiler emits an equality test against the first field. The wildcard `_` contributes no binding. A fresh map is allocated for each row, so a name bound on a failed attempt cannot become visible in its successor.

At runtime an integer is a JavaScript bigint, an atom is a string, and an empty list is represented by `null`. Tuples have a frozen array of items. Nonempty lists consist of immutable head and tail cells. In particular, the atom `nil` and the empty list are distinct. The comparison routine maintains pending pairs of terms. It immediately accepts identical values, rejects incompatible scalar or aggregate kinds, and compares corresponding children of equal-arity tuples or pairs of cons cells. The explicit pending list lets it descend through nested aggregates without calling itself for every element.

Consider `same({{nil, [1]}, {nil, [1]}})`. Separate constructions of the two inner tuples need not share storage. They compare equal because their corresponding fields compare equal. The implementation also has a test where storage identity matters, but for a different reason.

```elixir
def keep([_ | t]) do
  pair = {:saved, t}
  cell = [:new | t]
  {pair, cell}
end
```

Supplying `[1, 2, 3]` binds `t` to the existing list `[2, 3]`. Both aggregate constructions refer to it. The result has the value `{{:saved, [2, 3]}, [:new, 2, 3]}`. Encoding that result as JSON loses the information that the two occurrences share a tail. The unit test therefore compares the tuple field and the tail of the new cell by object identity before serialization. This supplies a concrete test for a future native allocator. A collector that moves the tail will have to repair every live reference to it.

## Where a failed match goes

The primitive comparison operations are reusable across different syntactic contexts. The meaning of exhausting the available patterns depends on the context in which the match occurs.

| Source construct | After a failed test | When no pattern succeeds |
|---|---|---|
| Function clauses | Try the next clause with the original arguments | `FunctionClauseError` |
| A case expression | Try the next row with the original subject | `CaseClauseError` |
| A binding such as `{:ok, y} = x` | Leave the successful path | `MatchError` |

For an ordinary binding, the compiler evaluates the right side once and collects tentative bindings. Only the success path adds them to the surrounding environment. In a case expression with more work to do after the match, successful branches instead transfer a result to a common block. In the example `classify/1` four alternatives send one result each to a join. The enclosing function combines that result with the original argument.

A call to the current function can become a jump when the result of the call is the result of the function. The compiler passes the need for a continuation through the final case expression. In `count/1`, the recursive call in the nonzero arm of the final case is a tail call. In `inc(inc(n))` the inner result still has a consumer. The frontend uses an ordinary call for that operation. Cross-function calls continue to use the host stack in this implementation.

## Running the example and reading the evidence

With the repository workspaces installed and the Elixir executable available, the application accepts tagged terms on its command line. This encoding distinguishes an atom from an integer with the same characters and preserves integers outside the exact range of JavaScript numbers.

```sh
npm run ex -w apps/elixir -- examples/demo.ex sum \
  '["list",[["integer","2"],["atom","skip"],["integer","5"]]]' '["integer","0"]'
```

The expected result is `["integer","7"]`. The checked-in reference also exercises an accumulator beginning at 9,007,199,254,740,993. Adding −1 and 3 while skipping the atom `false` gives 9,007,199,254,740,995. Converting the initial decimal string through a JavaScript number could lose precision before the first instruction executes.

The compiler calls `tk.std.verifySSA` after constructing the module. It also derives two snapshots from the same functions. The Ex snapshot lists the operations. The decision snapshot presents a reason for each recorded branch and preserves the block successors, source locations and terminator references. A test compares the successor lists and checks that tuple projections still point to the source file. This arrangement permits a reader to move between a pattern decision and the code that implements it without reconstructing a second control-flow graph.

The reference fixture records Elixir 1.15.1 and OTP 26. The live comparison recorded 21 outcomes from the trusted demo. After integration, checkpoint r4986 passed seven Elixir tests in each checks mode and both the Elixir and gate type checks. This second check used saved examples. The live result and the saved-fixture result establish different properties and were obtained in separate runs.

The implementation is commit `14aaef4`. Read `apps/elixir/src/quote.exs` for normalization, `src/compiler.ts` for row construction and tail transfer, `src/ir.ts` for the executable operation definitions and `src/terms.ts` for equality and serialization. The corresponding examples and checks live in `apps/elixir/examples` and `apps/elixir/test`. The original live comparison is recorded in `ttmp/2026/12/13/CTK-ELIXIR-001--executable-elixir-frontend/sources/02.log`.

The implementation establishes an executable meaning for ordered matching before the native representation has been chosen. A native backend can now be judged against the same inputs, failures, sharing constraints and control transfers. A useful next experiment is to force a collection between the two allocations in `keep/1` and then inspect both paths to the surviving tail.

## Observing scope through equality

In `u = {x = 2, x}`, both elements read the binding of `x` at entry to the tuple. The assignment in the first element contributes its result to the tuple and publishes a binding when the sibling group finishes. With `x = 1` on entry the tuple is `{2, 1}`, and the next expression reads 2. [The regression module](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/examples/siblings.ex) repeats this observation with a list and the arguments of a call.

A second observation distinguishes a lexical dependency from a variable that happens to be in scope. Define `make(x)` to return `fn -> :ok end`. Calling `make(1) === make(2)` yields true. Retaining the unused argument in the environment would make it false. The [free-variable walk](file:///home/manuel/code/wesen/go-go-golems/compiler-toolkit/apps/elixir/src/captures.ts) accounts for shadowing, the time at which a match publishes a new binding, and uses inside nested clauses. In six tests of unused, shadowed, rebound, nested, sibling and guard variables, the results were true, true, true, false, false, false on both BEAM and Ex.

The identity of the defining program matters as well. Lifted function numbers are local to a compilation. A closure passed to another program carries the original call operation, so a coincidentally equal function number in the receiver cannot capture the invocation.
