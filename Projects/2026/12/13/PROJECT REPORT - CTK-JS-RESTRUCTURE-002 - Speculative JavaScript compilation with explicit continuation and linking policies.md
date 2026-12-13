---
title: "Speculative JavaScript compilation with explicit continuation and linking policies"
aliases: ["CTK-JS-RESTRUCTURE-002 report"]
type: project-report
created: 2026-12-13
date: 2026-12-13
project: compiler-toolkit
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
tickets: [CTK-JS-RESTRUCTURE-002]
tags: [project, compiler-toolkit, javascript, optimizer, lowering, native-code]
status: complete
---

# Speculative JavaScript compilation with explicit continuation and linking policies

The JS compiler has to answer a precise question each time it specializes a value. If this assumption fails after JavaScript has already produced a visible effect, which instructions may run next? A useful division of compiler responsibilities follows from that question. Type analysis establishes what is known. The profile supplies observations. The specialized IR records checks and transfer points. Lowering implements those transfers according to the execution environment. Linking supplies the runtime, memory image and callable entries required by the resulting code.

CTK-JS-RESTRUCTURE-002 applied this division to the JavaScript application in compiler-toolkit. Its scope includes the previously supported Ign modules, ordinary and profile-guided builds, widened loop versions, handlers, forced failures, streaming compilation and runtime selections used for server-side rendering. The principal source changes are `84eed23`, `694604c` and `059beae`. The resource measurement in `94b68f2` lets us compare the magnitude of these stages with the later native compiler phases.

## Start with a value that cannot be recomputed

Consider a property read followed by integer arithmetic.

```javascript
function increment(o) {
  const x = o.value
  return x + 1
}
```

Assume a training run has frequently observed small integers. Suppose a later object has a getter that increments a counter and returns `2147483647`. JavaScript addition can return `2147483648`. Signed 32-bit addition cannot represent that result. A speculative lowering may use an integer operation if it also implements a transfer to the generic computation when the integer representation fails.

Restarting `increment` from its entry after the addition overflows would call the getter again. The observable result would include a second increment of the counter. The appropriate continuation for this example needs the value already read and the remaining computation. A getter that throws is another case. The exception must reach the program's exception handling logic with the effects performed so far. Throwing an exception and failing a speculation describe different transfers.

The example explains why the project has two legitimate failure policies. For a restricted, restartable function a host can run a more general implementation from its entry. A standalone program with visible prior effects needs a continuation at the right site. Combining the arithmetic implementation is useful. Combining these policies would be incorrect.

## Separate profile acquisition from the observations

The old profile module contained the representation of observations, operations on the data, execution machinery to collect them and facilities to deliberately change them for testing. Those activities have different dependencies.

| Module under `apps/js/src` | Operation | What the caller supplies |
| --- | --- | --- |
| `profile.ts` | Validate, combine and match observations | Profile records and function identities |
| `profile-recorder.ts` | Execute a training program and observe it | A translated module and runtime facilities |
| `profile-faults.ts` | Construct adverse training assumptions | A profile and selected distortions |

The distinction has operational consequences. Recording executes the entry program. Reading a matched profile does not give a workbench permission to execute user input. Code inspecting stored observations can operate on data without importing the mechanisms for deliberately falsifying those observations. The browser's ability to identify proxies safely is also relevant to the evidence available for object access specialization.

The application identifies functions using the bytecode keys discussed in [[CTK-JS-RESTRUCTURE-001 report]]. A name alone can identify multiple lexical declarations. The match associates observations with the actual input before the compiler derives assumptions about a call or property access.

## Build the typed program in stages

Ign records the operations of the bytecode program as an IR with explicit values and control flow. TJS is the JavaScript-specific representation in which tagged values, unboxed numbers, guards and fallback state are explicit. Mid is the representation shared by the later optimizer and native backends.

```mermaid
flowchart TD
  I[Ign module] --> D[Discover unsupported bodies]
  D --> P[Compute proven number types]
  O[Matched observations] --> N[Choose guarded narrowings]
  P --> N
  N --> W[Build wider loop versions where needed]
  N --> T[Construct TJS]
  W --> T
  P --> T
  T --> A[Optimize specialized bodies]
  A --> L[Lower callable entries to Mid]
  R[Runtime functions and image providers] --> L
  L --> M[Linked program]
```

In `whole/plan.ts`, `specializeWhole` first uses an untyped translation. This discovers functions the compiler cannot lower before number inference depends on their bodies. The proven analysis, called `T0` in the implementation, excludes the rejected functions. It can classify values without using observed input distributions.

Profile narrowing may contribute a second analysis, `T1`. The profiler records invocation and loop counts. The existing policy in `narrow.ts` considers functions whose invocation and back-edge counts together reach ten and excludes functions with the relevant catch control flow. It also records sites where an assumption previously failed. The threshold here describes the application's current policy. The restructuring did not tune it.

When a loop has a wider version, the compiler can derive `T2` by widening the relevant integer assumptions to numbers. This is significant for a loop that does most of its work within one invocation. A version change inside the loop must preserve the loop-carried state. Replaying all earlier iterations would change the program's cost and potentially its effects.

The plan contains typed functions and rejection information along with the profile match, versions and observations from subsequent transformations. The follow-up API work separates the pre-optimization result from the mutable optimization run. This gives an editor a specific result it can reuse when the user changes an inlining budget.

## Two control-flow questions require different edges

A basic block's terminating instruction determines ordinary successors. A speculative operation can also leave the block before its last instruction. TJS represents this with a `bailout_state` that names a destination and supplies argument values. This additional relation affects copying, reachability and the propagation of value facts.

Consider the following schematic TJS. Names and instruction spelling are simplified to expose the relevant dependencies.

```text
B(x, receiver)
  s = bailout_state site=add to=generic (x, receiver)
  n = untag_int32 x, s
  v = checked_add n, 1, s
  store receiver, v
  jump done(v)

generic(original, object)
  sum = generic_add original, 1
  ...
```

A transformation copying `B` needs to discover `generic` and arrange for its parameters to receive the copied arguments. An analysis that propagates heap facts after `store` cannot infer that the store occurred on the transfer to `generic`. That transfer may have left at the untag operation. Treating an interior departure as an ordinary edge after the store would make the analysis unsound.

`tjs-flow.ts` builds an extended successor view using `tk.view.graph` and runs the existing `tk.std.depthFirst` traversal on that view. Ordinary dominance still uses the conventional control-flow graph. The application defines the extra successors because it knows what a TJS state means. The toolkit owns the traversal algorithm.

The utility `forwardResumeArgument` examines each occurrence of a value in a state's argument list and forwards the corresponding destination parameter into the current work set. One value can occur at multiple argument positions. Mapping only the first occurrence would lose information. `incomingStates` builds a reverse index for consumers that start at the destination. Replacing a state or retargeting it invalidates that index.

This separation removes the need for each of inlining, virtual object analysis, iteration and retyping to rediscover the continuation convention. A simpler scheme that added every transfer to the ordinary CFG would have changed the facts computed by consumers that require whole-block dominance.

## Share checks and specialize the exit

The shared routine in `lower-ops.ts` accepts a Mid builder, the TJS operation, an operand mapping and a failure callback. Its structure can be written as the following pseudocode.

```text
obtain the operands for the selected arithmetic operation
for each enabled precondition
    emit a transfer if the precondition fails
emit the arithmetic operation
for each enabled result check
    emit a transfer if the result fails the check
return the result value
```

The order matters. A native operation that could trap requires a test before the instruction executes. An overflow check that inspects the result needs that result to exist first. Both lowerings consult the same operation definitions and list of checks. The caller supplies the actual transfer. The specialized negation path, for example, emits subtraction from zero in Mid.

A monolithic lowering function with a mode parameter could also represent these alternatives. Its callers would have to provide the union of the state needed for both transfer policies. A callback lets the shared routine speak only about failure conditions. `whole/exits.ts` and related JS-specific routines retain the machinery for recovering live state, while the host lowering can select its own safe restart behavior.

### Property access and slow calls

An inline cache records assumptions that can avoid a general lookup at a particular access site. The code that implements a named load needs knowledge of layout and the property location. An indexed access has different checks. A construction operation can involve allocation and a new receiver. The new `ic` directory groups these emitters around the state they use, with separate files for named, indexed, global, construction, field and string operations.

A fast property path must still preserve a slow path for cases outside its assumptions. A call through an unknown getter can change the heap and can throw. Reusing an earlier field value after such a call requires proof that the relevant fact survived. This is why the map-effect tests exercise calls and invalidation, and why the load-elimination setting is a useful experiment for the workbench.

## Link a complete program or emit one body at a time

A compiled program needs a stable mapping from functions to callable entries, runtime services and a memory image. The program contains uniform call entries for general calling conventions. It can also contain direct entries for callers with more specific information. The workbench uses the body corresponding to a selected JavaScript function when it relates Mid instructions to source.

`whole/link.ts` orchestrates full compilation. Function planning, access planning, resume construction, body generation, calls, properties, guards, numeric operations and exits have distinct owners. Layout providers are supplied explicitly to the image builder. That makes the set of contributors visible when constructing the runtime. Registration via imports had made initialization dependent on which modules another client happened to load.

In `whole/stream.ts` the compiler declares closures before translating any one body. Forward references can then use indices. A shared image grows as bodies introduce literals. Final addresses and the garbage collector's layout are emitted with the runtime after the last body. The baseline streaming path deliberately omits cross-body speculative optimization. Its memory-lifetime objective differs from retaining the full graph for global transformations.

The two schedules share the construction of the runtime image and the implementation of body lowering. Forcing a streaming client to construct the complete optimized module would remove the primary reason for streaming. Maintaining a second implementation of every operation would duplicate the exact arithmetic and continuation behavior that the tests exercise.

## Measurements from two complete builds

The timing request `r5015` ran the existing `bench-js` procedure on uu. The comparison used Node 22.23.5 and the profile-guided native build, with three rounds on the reserved timing CPU. Startup, Acorn parsing and React server rendering all produced their expected results. Build measurements come from compilation, separately from the timed program executions.

| Measurement | Acorn parse | React SSR |
| --- | ---: | ---: |
| Whole-program compilation | 53,482 ms | 28,063 ms |
| Mid optimization | 58,843 ms | 28,172 ms |
| Instruction selection | 43,111 ms | 19,963 ms |
| Register allocation | 127,123 ms | 61,493 ms |
| Total reported build time | 319,108 ms | 153,834 ms |
| Output bytes | 6,747,808 | 2,979,104 |
| Build process peak resident memory | 7,429,048 KiB | 3,837,316 KiB |
| Startup-corrected Node run | 502 ms | 448 ms |
| Startup-corrected native run | 934 ms | 1,474 ms |

The selected phase rows omit other phases included in the totals. Register allocation consumed 39.8% and 40.0% of the respective build totals. The native runs took 1.86 and 3.29 times the corresponding startup-corrected Node runs. The timing tool flagged variability in the startup and React samples. Those ratios describe this experiment. They cannot establish whether restructuring made the compiler faster because the experiment did not run the earlier compiler under the same conditions.

Peak resident memory describes the entire build process. For example, 7,429,048 KiB divided by 1,048,576 is about 7.08 GiB. Assigning those seven GiB to the allocator on the basis of its elapsed time would be an error. Phase-specific live counts and retention measurements are appropriate follow-up work for CTK-JS-APPS-010.

## Verification and reading order

The focused gate in `CTK-JS-RESTRUCTURE-002/sources/js-ops2.txt` passed 24 flow tests and 21 linking and lowering tests in each check mode. The latter include real streaming, compiler bundling, retyping, forced exits, integer cases and origin tracking. The benchmark reporting gate passed six cases. The broader native and GC checkpoint `r5020` was in progress when these measurements were written. Its status is tracked in the ticket diary.

Read `whole/plan.ts` first and identify exactly when a hypothesis about an observed number enters the representation. Next read `tjs-flow.ts` and `whole/resumes.ts` with the getter example in mind. Follow the failed arithmetic check through `lower-ops.ts` and the supplied failure continuation. Finish with `whole/link.ts` and `whole/stream.ts`. The central design decision becomes testable at each of these boundaries. A change to a speculative assumption should alter the selected computation while preserving every effect that already happened.
