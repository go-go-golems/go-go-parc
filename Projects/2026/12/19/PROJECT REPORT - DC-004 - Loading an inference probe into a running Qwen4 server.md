---
title: "Loading an inference probe into a running Qwen4 server"
aliases: ["Programmable inference DC-004"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-19
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "10a7d19"
source_ticket: DC-004
---

# Loading an inference probe into a running Qwen4 server

The first program counted eighteen rounds. Its replacement ran eighteen times and incremented a counter once. Between the two requests the server kept the same model, GPU allocations and process. The change was a program submitted over a local socket. This small experiment establishes the first execution boundary in the programmable inference runtime.

> [!summary]
> An operator can compile a restricted TypeScript handler, attach the resulting instructions to the running Qwen4 CUDA server and inspect its maps. A second handler can retain state for the duration of a request. The tests establish that a program can change what we measure while preserving the observed completion on this workload.

## What does a width counter count?

Speculative decoding evaluates several hypothetical continuations at once. One input is the previously emitted token. The rest are draft tokens. The width of a verification call is the number of inputs submitted to the target model. How many outputs are usable depends on agreement between the draft and the target.

It would be tempting to attach a counter where the controller chooses a width. For a study of GPU work this would observe the wrong quantity. The controller may request sixteen rows when only three positions remain before a change in the attention algorithm. The engine executes three. Counting sixteen introduces an error of thirteen rows on this one observation.

The new hook runs once the host has the result of the verification call and knows how many times the callback ran. Both `requested` and `width` are accessible. A program author chooses which question to ask.

```ts
const counts = counterMap("widths", "width")
on("round_end", r => {
  counts[r.width].add(1)
})
```

The program declares a persistent counter map. A map associates a numeric key with a count. On an observation at width three, the runtime selects entry three and adds one. There is no need to copy an array of logits or publish the prompt to a separate process.

## How a statement becomes an instruction

The operator runs `tools/decoding-compiler/programs.mjs`. The TypeScript parser reads the file as syntax. The compiler recognizes declarations and one handler. A field access is checked against `crates/inference-programs/schema.json`. Compiler Toolkit operations describe scalar reads, arithmetic, control flow, state and updates. A traversal emits register instructions with a line number on each one.

```text
line 3    field   register 0, width
line 3    const   register 1, 1
line 3    add     widths, register 0, register 1
```

A register is a temporary numeric slot for one invocation. Field access copies a scalar into that slot. The third instruction uses the first register as the map key and the second as the increment. The server needs neither a JavaScript runtime nor access to the file used to generate these instructions.

The distinction between authoring and execution is essential for admission. A client can write a JSON instruction stream by hand. The server therefore checks the submitted artifact again in `crates/inference-programs/src/lib.rs`. A source location is useful for a diagnostic but cannot certify the instruction that carries it.

### Conditional execution

Consider a counter that records only the first width in each request.

```ts
const counts = counterMap("first", "width")
const seen = state("seen")
on("round_end", r => {
  if (seen == 0) {
    counts[r.width].add(1)
    seen = 1
  }
})
```

Here `state` declares a cell in a request frame. Assignment changes the value of that cell in this restricted language. The first read supplies zero. Once the branch runs, subsequent invocations see one. A new request starts with another frame, while the persistent count belongs to the attached revision.

The interpreter implements the condition with a forward jump. A validator knows the set of initialized registers at every instruction by traversing the stream in order. When paths meet, it retains a register type only if all incoming paths establish the same type. A value defined exclusively inside the conditional cannot be consumed unconditionally afterwards. Rejecting backward jumps bounds execution by the length of the stream.

For this implementation, 32 temporary registers occupy 256 bytes. Sixteen attached programs of at most 256 instructions bound a single observation to 4,096 instruction visits. Each revision admits 256 occupied counter keys. A program that derives ever-changing keys eventually increments its dropped-update count. These limits control resource consumption. The cost of a map operation and the time to acquire a lock still depend on execution conditions.

## The lifetime of a revision

The command listener in `crates/inference-programs/src/control.rs` is optional. It uses a Unix socket in an owner-only directory. The inference API does not expose an upload route. The controller validates the new artifact, checks the expected revision and changes the registry under a write lock.

The single-slot generation loop takes a snapshot when generation begins. Each entry contains a shared reference to a program and a fresh state frame. An in-progress request can keep executing the previous revision after a replacement. New requests see the new revision. Because counters belong to the revision, the new first-round counter starts empty even when the replaced program had counted thousands of events.

```text
request A     acquire 1 ------- observe 1 ------- release
registry      version 1 --- replace ---> version 2
request B                                acquire 2 --- observe 2
```

The Rust replacement test holds the first snapshot while publishing the second. Updating the old snapshot leaves the new counter at zero. A stale detach is rejected. These tests exercise a property that repeating sequential HTTP requests cannot establish by itself.

## Two measurements with different purposes

The archived replay runs the same Rust interpreter over 303 round observations. Its histogram included ten width-one calls, ten width-two calls and forty-two width-three calls. The remaining buckets contained 20, 93, 46 and 82 observations at widths four, eight, twelve and sixteen. Their sum is 303 and no update was dropped. This checks the translation and field selection on a known input.

The live exercise used Qwen4 with DFlash2, one slot, a 4,096-token context and an FP8 cache on a GB10 DGX Spark. An isolated server received repeated 64-token requests. Each width-counter request yielded five four-row and thirteen eight-row calls. Each replacement counted one initial width of eight. The normalized response message hash was unchanged.

| State | Observed elapsed times in milliseconds |
|---|---|
| Unattached | 544.05, 507.08 |
| Width counter | 493.23, 494.06 |

The small sample and warm server state prevent estimating the probe's incremental cost from this difference. The useful result is that live execution, inspection, replacement and detachment all succeeded. A separate workload must isolate the cost of more demanding observers.

## Repeating the experiment

The commands in `tools/decoding-compiler/PROGRAMS.md` compile an example and run the archived replay. For a live test, use a fresh private socket directory and enable `--program-socket` on the test server. The ticket's `scripts/live4.py` checks response equality and map totals before replacing the observer. Its archived output is in `scripts/spark.log`.

The first application has no authority over the model's choice of token. This separation makes the next experiment precise. We can extend the set of observations, measure transport loss and compare timing without assigning a program the power to change the generation decision.

## Source and further reading

The source for this study is `/home/manuel/code/others/llms/lunatic-local` at `10a7d19` on `research/decoding-compiler`. The ticket at `ttmp/2026/12/19/DC-004--inference-program-language-compiler-and-runtime` contains the implementation guide, diary and reproducible exercises. The preceding report is [[PROJECT REPORT - Decoding Compiler - How Qwen4 delivered the same 768 tokens with 112 fewer verification rows]].
