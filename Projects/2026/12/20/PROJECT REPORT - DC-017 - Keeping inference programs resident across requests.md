---
title: "Keeping inference programs resident across requests"
aliases: ["Programmable inference DC-017"]
tags: [project, project-report, inference, compiler-toolkit, rust]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "7a3090f"
source_ticket: DC-017
---

# Keeping inference programs resident across requests

Suppose a generation is waiting for the GPU when an operator replaces the program that decides how many tokens to verify. Which program should run when generation starts? In this implementation the answer follows from a precise event in the request lifecycle. Admission resolves the program references. The queue owns those references until the generation finishes. Changing the published mode affects subsequent admissions.

A related question concerns measurement. Two callers can run exactly the same instructions. If each asks how many tokens it received, the answer has to depend on its own execution history. Sharing the code is desirable. Sharing the counter would change the quantity being measured.

> [!summary]
> DC-017 introduces a resident catalog in the inference engine. Each mode pins an ordered set of verified programs. Each invocation receives independent state, statistics and event storage. In a local optimized Rust experiment, alternating two resident selectors required about 1.31 microseconds per invocation. Reconstructing and verifying the corresponding inline definitions required 3.79 to 3.88 microseconds. This experiment measures host work before model execution.

## The three objects involved in a generation

A *program* is a set of instructions that the engine evaluates at particular points in its execution. A *hook* specifies one such point, the fields available there and the operations a program may perform. A width selector, for example, sees information about the proposals available for verification. The engine can offer a menu of feasible widths. A proposed action outside that menu cannot force the engine to verify nonexistent tokens.

A *mode* names a collection of program revisions. A caller might want a width selector together with a measurement program that records accepted tokens. A second mode might use another selector with the same measurement program. The ability to share individual definitions is useful because the observer can be held constant during an experiment.

An *invocation* is a single execution of that collection in a request. It begins before the request enters the generation queue. Its terminal observation includes the worker's outcome, how many tokens were sent and elapsed time. An invocation can produce text, individual observations and a final summary. Each of those quantities has a different source.

Consider a deployment that proceeds in the following order. Revision numbers in this example assume no other registration occurs.

| Revision | Operation | Object retained |
|---|---|---|
| 1 | Register `Width` | A selector choosing four |
| 2 | Register `Measure` | A delivery counter |
| 3 | Publish `Code` | `Width@1` and `Measure@2` |
| 4 | Register another `Width` | A selector choosing eight |
| 5 | Publish another `Code` | `Width@4` and `Measure@2` |

After operation four, the latest `Width` and the width used by the latest `Code` differ. Publication already resolved the component references at operation three. Only operation five changes what a new request using the bare name `Code` selects. A caller can still specify `Code@3` while that version remains published.

## Ownership across the queue

The original operator registry supports a live set of attachments. Its snapshot copies references to the active programs and allocates a fresh interpreter frame for each. A frame contains state visible to later callbacks in the same bundle, temporary edits and a bounded history of observations.

Statistics have a different lifetime in the operator interface. A program accumulates them across requests so an operator can inspect an entire deployment. An operator reading all delivery events is asking a legitimate question. The per-invocation interface needs a narrower population. Reusing the global event queue would let one reader consume records needed by another.

```mermaid
flowchart TD
    M1["Code revision 3"] --> A["Width revision 1"]
    M2["Code revision 5"] --> B["Width revision 4"]
    M1 --> O["Measure revision 2"]
    M2 --> O
    O --> H["Shared verified instructions"]
    H --> X["Invocation X"]
    H --> Y["Invocation Y"]
    X --> SX["X frame, counters and events"]
    Y --> SY["Y frame, counters and events"]
```

The Rust implementation uses an `Arc<[File]>` for the verified instructions. An `Arc` maintains a reference count for an allocation. Cloning the reference does not duplicate the instruction array. The last owner releases the allocation. A resident program also holds its resolved activation plan when the definition requests an operation on the model. That plan preserves references to the target and any permitted vector.

For a new invocation, `Program::instance` copies the revision, clones the immutable references and allocates fresh `Stats`. The session supplies a fresh `Frame`. The worker and the output reader retain references to the same private instance. A second invocation receives another instance even if its references identify exactly the same version.

There are consequently two separate reasons why memory may remain allocated after removal. A published mode retains its component definitions, and an admitted request retains the code required to finish. The catalog prevents deletion of a component used by a published mode. After removal of the mode and its component entry, a queued request can still finish with the old code. The test checks the decision after both removals.

## The admission algorithm

`Catalog::bind` obtains the requested mode or resolves an inline collection. A read guard covers name resolution. The function releases that guard before invoking handlers. This matters for a long generation. Publishing another mode does not have to wait for an existing invocation to finish.

```text
resolve selection under the catalog read lock
retain the resolved definitions
release the read lock
snapshot the live operator programs
check combined attachment budget
for each resolved definition:
    compare its active actions with the session
    allocate an instance with private statistics
    append the instance and a fresh frame to the session
    retain the instance in the output handle
run request_start in the bound session
return request and output handle
```

The compatibility check occurs twice for a published collection. At publication it checks the components against one another. At admission it checks the currently installed operator attachments as well. An operator could have installed a sampling transformation after publication. Two programs that both claim the same transformation would make the applied change ambiguous. The admission test installs such a conflicting selector and verifies that the conflict is detected.

Several observers can read the same fields. They can count, emit or group observations independently. A program with a shadow selector can calculate a proposed action for comparison. The active selector retains authority over the actual choice. These rules use the same compatibility helper as the local operator interface.

A single invocation has a stable set of programs even when execution moves between components. The queue owns a `Request`. The worker enters its session while calling the engine. A nested `Session::begin` obtains the bound session. References to the same frame preserve changes made in earlier callbacks. Leaving the binding restores the previous thread-local value. This order is important for workers that serve successive requests on the same thread.

## How a numeric event acquires a name

The interpreter executes `Emit` with a vector of register numbers. The numeric contents alone do not identify the units of the fields. A deployment definition can associate the hook with a channel name and an ordered list of field names.

For a delivery observer, the channel might be `token` and its sole field `ordinal`. The first two events would then expose ordinal values zero and one. A named record requires matching arity on every emitting branch of that hook. The loader checks the declaration against the verified instructions. Unlabelled records retain their numeric arrays. A captured history also retains its capture information, because the fields remembered earlier can differ from the fields emitted by a normal callback.

Final results have another representation. The interpreter uses keyed integer accumulators. A scalar counter occupies bucket zero. A map preserves the keys. A histogram groups frequencies by a key and then by observed value. A declaration specifies which results to export and how to project them. Empty counters yield zero. Empty maps and histograms yield empty objects.

The loader checks that a scalar declaration actually writes to key zero. Checking every use of a particular register number throughout the file would be too restrictive. The compiler can reuse that register for a different intermediate result. The implementation checks the writer reaching the update and excludes jumps that could bypass its constant initialization. This accepts the direct counter form produced by the compiler. More general proofs about computed keys would need additional analysis.

## A pressure test with an exact expected answer

One test runs the same measurement program on two threads. It records a delivery counter, emits one record per delivery, updates a histogram with the delivery index and records the terminal sent count under a separate name. The short invocation receives two deliveries. The long one receives 257.

The existing interpreter bounds both the number of retained event records and the total number of statistic buckets at 256 per instance. Those two capacities are independent. Before the long invocation drains any records, the first 256 emissions fit. The final emission increases the lost-event count by one.

The bucket arithmetic is different.

1. The first delivery allocates the scalar delivery counter and a histogram bucket for index zero.
2. After 255 deliveries the scalar and 255 distinct histogram entries consume the full capacity.
3. The next two deliveries update the existing scalar but cannot allocate the two new histogram entries.
4. Request termination attempts to allocate the independent sent counter. That operation also cannot allocate a bucket.

The resulting scalar is 257, the number of lost events is one and the number of dropped updates is three. An application interpreting a projected zero must therefore inspect the loss fields as well. Zero can describe an absent observation, and resource pressure can also prevent creation of a desired bucket.

The short invocation returns two complete records, a scalar of two, a terminal sent count of two and two histogram entries. Draining the long invocation twice leaves the short invocation untouched. This is a stronger check of isolation than comparing a combined sum.

## Measuring the cost of switching programs

The release executable in `crates/inference-programs/examples/resident.rs` registers two versions of a width selector and publishes a mode for each. The fixed case calls one repeatedly. The alternating case chooses the other mode on every second iteration. The inline case constructs the corresponding definition from JSON values on every call. Each execution selects a width, checks it, finishes the request and releases its handles.

The experiment uses the same 100,000-iteration count as the preliminary registry probe. It runs the three conditions in forward and reverse order. Each cell below is elapsed time divided by invocation count.

| Condition | First pass, ns | Second pass, ns | Width-eight decisions per pass |
|---|---:|---:|---:|
| Fixed resident | 1,884.2 | 1,487.2 | 0 |
| Alternating resident | 1,308.3 | 1,315.1 | 50,000 |
| Alternating inline | 3,789.6 | 3,882.6 | 50,000 |

The measured alternating path incurred no visible penalty relative to the fixed condition in this sample. The fixed condition itself varied substantially. Two passes are insufficient to infer that switching improves performance. The clearer difference is the repeated cost of constructing and validating definitions inline. That difference includes JSON value conversion and metadata preparation as well as verification.

The experiment contains no HTTP serialization, waiting for the model, CUDA execution or token decoding. In particular it cannot establish whether different programs cause graph recapture or invalidate cached model state. Those questions require measurements on the device with corresponding output checks.

## Reproduction and review

```bash
cargo +1.90.0 test --offline --locked -p inference-programs
cargo +1.90.0 run --offline --release --locked \
  -p inference-programs --example resident -- 100000
```

The package suite passed 26 tests. At revision `7a3090f`, read `crates/inference-programs/src/catalog.rs` alongside `crates/inference-programs/src/lib.rs`. The DC-017 workspace contains the implementation guide, diary and raw observations in `various/resident.txt`. The source for the earlier activation work is described in [[PROJECT REPORT - DC-016 - Measuring and changing activations inside Qwen4]].

The catalog deliberately lives in one server process. Its numeric references describe that process's publication history. A client starting a new deployment should install the source document again and use the references returned by that installation. Persisting a reference across restarts would require an additional definition of deployment identity.
