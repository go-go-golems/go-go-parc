---
title: "Measuring the time between Qwen4 verification graphs"
aliases: ["Programmable inference DC-010"]
tags: [project, project-report, inference, cuda, speculative-decoding]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-010
---

# Measuring the time between Qwen4 verification graphs

A CUDA graph lets the CPU submit a recorded sequence of GPU operations with one call. In a Qwen4 decoding run, the profiler recorded just such a call to verify a block of proposed tokens. The call took 56.672 microseconds. The GPU began work 1.616 microseconds after the call began. How much time would we save if the GPU chose and launched the next computation itself?

The answer depends on when the preceding computation finished. In this example, it finished 25.328 microseconds before the host entered the launch call. The entire interval between readiness and execution was therefore 26.944 microseconds. Even if a device program eliminated every cause of delay in that interval, most of the duration of the host call would still be irrelevant to the calculation. The GPU was already running.

> [!summary]
> The DC-010 experiment measured 244 warmed graph launches during 6.361 seconds of speculative decoding. Together the measured gaps occupied 5.301 milliseconds. Eliminating every gap at zero cost would increase throughput by about 0.0834%. The experiment required a possible gain of at least 3% before implementing a device continuation. The existing host dispatcher remains in use.

## The computation that one launch represents

A language model generates a sequence of token IDs. Given a prompt, the target model processes the prompt in a step called **prefill** and selects the first output token. In ordinary greedy decoding the engine feeds that token back into the model, takes the highest-scoring successor and repeats. The expense of evaluating the target makes it useful to test several proposed successors in one invocation.

DFlash2 supplies proposals. The block used in this example contains an **anchor**, the token already selected for the next input position, followed by seven guesses. The target evaluates all eight input rows in parallel subject to causal attention. Each row predicts what comes after the input at that row. The guesses form a valid continuation for as long as they agree with those predictions in order.

Generation 4 in `scripts/profiled.txt` starts with 36 prompt tokens. Prefill yields ID 2. The first graph then evaluates a block at position 36 and finds three successive matches. The table reconstructs the relevant prefix from the recorded IDs, match count and new anchor. The trace does not record the value of the first wrong guess.

| Target input position | Input ID | Prediction | Consequence |
| ---: | ---: | ---: | --- |
| 36 | 2 | 80466 | The first guess agrees |
| 37 | 80466 | 30871 | The second guess agrees |
| 38 | 30871 | 18182 | The third guess agrees |
| 39 | 18182 | 303 | The fourth guess differs, so 303 becomes the new anchor |

The model retains the four input positions 36 through 39. The caller receives four new IDs, beginning with 80466 and ending with 303. The next position is 40. The distinction between retained inputs and produced outputs explains why the next graph must process 303 even though the caller has already seen it.

The device kernel `q4_df2_accept_advance` implements this rule. In the following pseudocode, `target[i]` is the prediction from input row `i` and `block[0]` is the old anchor.

```text
m = 0
while m + 1 < width and target[m] == block[m + 1]:
    m += 1

advanced = m + 1
next_anchor = target[m]
next_position = position + advanced
new_outputs = target[0:advanced]
```

If the first guess is wrong, the target still supplies one output. If every guess agrees, the last row predicts an additional token. These two cases bound the progress of a width W launch between one and W positions.

## Finding the host decision

A CUDA graph records a sequence of operations for repeated execution. In `Qwen4Cuda::launch_df2_round`, that sequence covers the forward pass, the output head that selects tokens, agreement testing, updates to recurrent model state and preparation of the next draft block. Moving the host decision to the GPU leaves all of those operations to be executed.

The CPU still has work to do once a round finishes. It reads the count, output IDs and next position after stream synchronization. It updates a moving average of matches, invokes a callback for each output the request can receive, and checks whether generation should continue. For a continuing request it prepares the next inputs and chooses how many rows to verify. The legal width depends on available proposals and the context boundary.

```mermaid
flowchart TD
    A["GPU verifies a candidate block"] --> B["GPU determines the matching prefix"]
    B --> C["GPU commits retained state and prepares the next draft"]
    C --> D["CPU reads completed results"]
    D --> E["Update match history and call the output sink"]
    E --> F{"May the request continue?"}
    F -->|No| G["Return with the delivered prefix"]
    F -->|Yes| H["Choose width and prepare inputs"]
    H --> I["Dispatch next target computation"]
    I --> A
```

The choice between direct execution and replay occurs in `run_df2_round`. For effective widths 4, 8, 12 or 16 the runner can reuse a graph indexed by width, short-context mode, output head and whether the draft must provide confidence scores. An uncached combination requires capture, instantiation, upload and synchronization. An existing executable needs only a launch. A width shortened to three near a context boundary takes the direct path.

This distinction affects how we instrument the code. A graph can be present in the cache after its first launch even though the request paid the entire cost of creating it. DC-010 checks the cache before dispatch and records `capture_upload`, `replay` or `direct`. The measured question concerns replay once the needed combinations exist.

## Making the comparison repeatable

A policy that produces exactly the same text can change the number of target evaluations. The first attempt at a timing assertion failed on the code prompt because the comparison used a cold reference. The revised experiment retained that evidence and separated prompt preparation from the measured repetitions.

The runner uses one slot on an NVIDIA GB10 with a Qwen4 target, DFlash2 draft, a 4,096-token context and a prefill chunk of 512. Each full run produces 64 tokens with greedy selection. The three cases deliberately exercise different decision paths. Each policy is paired with its own prompt throughout, so the table cannot rank the policies against one another.

| Prompt | Width rule | Prompt IDs | First-pass rounds | Warm rounds per request |
| --- | --- | ---: | ---: | ---: |
| Stable priority queue | Native | 36 | 18 | 18 |
| Shipment records | Compiled | 38 | 15 | 13 |
| Seasonal daylight | Confidence | 39 | 33 | 30 |

All three cold runs returned the same token IDs as their warmed counterparts. All three had a different ordered plan. Even the two counts of 18 conceal a difference. The target's reusable prompt state and the draft model's evolving vocabulary shortlist have different lifetimes. The comparison must check both the output and the work that produced it.

The harness first records a cold pass, then a separate priming pass. It runs an unmarked and a marked request, then repeats the pair in reverse order. A final request stops early. The entire schedule runs once with graphs, once with direct dispatch and once with graph tracing in Nsight Systems. Each run contains 21 requests. The reducer compares every output ID and, for each round, the position, requested and effective widths, match count and delivery count across the three executions. It also checks equality among the four warmed passes for a given prompt.

The warmed population contains four repetitions of 18 + 13 + 30 rounds, giving 244 launches. The larger figure of 374 graph launches in the profiler includes the cold, priming and cancellation passes. Including all 374 in the numerator while timing only steady decoding in the denominator would overstate the opportunity.

## Two ways to measure the gap

The existing policy timer measured a mean of 73 nanoseconds in the earlier DC-003 native experiment. It ends after plan selection. Input preparation, launch and completion occur outside that timer. A separate clock around stream synchronization can include nearly an entire target computation. Adding these clock readings cannot tell us when the GPU could have started the next round.

### Ordered CUDA events

`round_timing.rs` allocates a readiness event and pairs of start and end events before generation. The runner records them in the same stream as the work. The existing verification synchronization establishes that the events have completed. The code reads the times after generation, so collecting a timestamp does not require an extra wait between decisions.

The initial gap begins at the initial draft readiness marker. Each subsequent gap begins at the previous end marker. For round i the two intervals are computed as follows.

```text
before_gpu[i] = elapsed(previous_end, start[i])
gpu[i]        = elapsed(start[i], end[i])
previous_end  = end[i]
```

Generation 4 in the separate, unprofiled `graphs.txt` run illustrates the proportions. The first gap was 13.984 microseconds and the bracketed work took 28,406.113 microseconds. The second gap was 13.664 microseconds and the work took 29,383.327 microseconds. Markers also have a cost, which is why the schedule includes otherwise identical unmarked requests.

### The profiler timeline

The independent check uses CUDA activity records exported to SQLite by Nsight Systems. The extraction script joins each graph execution to its `cuGraphLaunch` invocation using the correlation ID. It checks that the graphs occupy the expected stream and that the number of executions matches the recorded rounds. This gives a common time coordinate for comparing CPU submission with GPU execution.

The first graph in a request uses the end of the last preceding kernel, copy or memory set on that stream as the readiness estimate. Every later graph uses the previous graph's end. For the opening example, correlation 33758 on stream 13, subtracting the readiness timestamp from each endpoint gives the following sequence.

| Event | Offset from readiness |
| --- | ---: |
| Preceding stream activity ends | 0 µs |
| CPU enters the launch call | 25.328 µs |
| GPU starts the graph | 26.944 µs |
| CPU returns from the launch call | 82.000 µs |
| GPU finishes the graph | 28,459.264 µs |

The call overlaps the first 55.056 microseconds of execution. The whole interval from readiness to graph start is still only 26.944 microseconds. The scripts use one clock within each calculation. A host `Instant` in one run cannot be subtracted from a CUDA event time in another.

The extraction also measures the union of recorded auxiliary activities in each gap, counting overlapping intervals only once. In the warmed profiler population it found no such overlap in the captured activities. Of the 5.301 ms charged, 4.597 ms fell before host submission. Charging the entire gap includes possible queueing and driver delay and gives the proposed optimization every benefit in this calculation. Other clients could still be running on the device. A gap on this stream cannot establish device-wide idleness.

## Turning timing into a decision

Let N denote the useful outputs after the first callback, T the time from that callback to return, and H the portion of T that could disappear. Suppose the successor computation itself takes exactly the same time, and suppose that selecting it on device is free. The relative rate gain is then

$$
g = \frac{N/(T-H)}{N/T}-1 = \frac{H}{T-H}.
$$

The project's E4 criterion asks for at least 3% higher throughput than warmed replay. Solving the inequality for the required fraction gives

$$
\frac{H}{T} \geq \frac{0.03}{1.03} = \frac{3}{103} \approx 0.029126.
$$

In the profiler run that fraction corresponds to 185.274 ms. The entire observed gap is smaller by a factor of about 35. The independent measurements differ somewhat in their point estimates and agree on the decision.

| Measurement | Time charged | Decode time | Maximum relative rate gain under the model |
| --- | ---: | ---: | ---: |
| CUDA events, marked warm requests | 1.571 ms | 3,175.627 ms | 0.0495% |
| Profiler, all warm requests | 5.301 ms | 6,361.072 ms | 0.0834% |

A further sensitivity check combines the highest observed gap sum for each prompt with its shortest unmarked decode time. This deliberately favorable combination yields ceilings of 0.0916% for code, 0.0917% for records and 0.0990% for prose. These are empirical checks on the observed schedules. They provide no statistical bound on other prompts or hardware.

For a check on measurement overhead, the six unmarked graph requests delivered 378 post-first tokens in 3.178 seconds, or 118.94 tokens/s. Markers changed the measured time by −0.077%. With so few repetitions the sign carries little information. Direct submission achieved 117.59 tokens/s. The corresponding 95th percentiles of successive callback intervals were 29.13 ms for graphs and 29.08 ms for direct execution. Several callbacks can arrive only nanoseconds apart after a single graph. These gaps describe the runner's delivery pattern, before network transport.

## Why cancellation belongs in a dispatch experiment

In the cancellation test the callback records the prefill output, then records the first output of the first verified block and asks generation to stop. The code case has already computed four new outputs at that point. Three stay undelivered. The records and prose cases leave two and five respectively. Each trace contains just one verification round, and both visible IDs match the start of the full request.

An independently launched successor would have to preserve this behavior. Its writes could belong to a prefix the service will never publish. The runtime would need to identify the request and slot generation, retain the predecessor's result until the last reader finishes, and isolate any tentative recurrent and draft state until the callback permits progress. Those costs are absent from the optimistic bound.

DC-010 therefore stopped after measurement. It implemented instrumentation and a reproducible feasibility test. A device continuation remains a design proposal. A new measurement would be justified if a more expensive controller, a different scheduling configuration or a different device introduced substantially larger exposed intervals. Improvements to the target kernels would change the work inside each graph and require a separate experiment.

## Reproducing the decision

The source checkout is `/home/manuel/code/others/llms/lunatic-local` at `d5e4754`. The instrumentation and matched experiment are recorded in `3475b07` and `e28ee5c`. From the repository root the committed traces are sufficient to reproduce the calculation without a GPU.

```sh
cd ttmp/2026/12/19/DC-010--compiling-bounded-continuations-for-the-gpu/scripts
python3 02-bound.py | diff -u results.txt -
```

The ticket's `design-doc/` explains the conditional continuation design. The cold-reference failure and the revised population appear in Steps 3 and 4 of `reference/01-diary.md`. For a fresh run, `scripts/00-run.sh` records the three invocations and the SQLite export for Nsight Systems 2025.3.2.474 on driver 580.178.04. The code responsible for the measurements is split between `crates/cli/src/bin/perf_qwen4_cuda/gaps.rs`, `crates/cuda/src/round_timing.rs` and `crates/cuda/src/qwen4_runner.rs`. The acceptance loop is in `crates/cuda/cu/qwen4_dflash2.cu`.

## Related reports

[[PROJECT REPORT - DC-006 - Choosing speculative work inside a running inference engine|The width-selection study]] explains how the runner chooses legal work before dispatch. [[PROJECT REPORT - DC-011 - Choosing verification width from confidence and expert history|The adaptive scheduling study]] changes those decisions and measures the effect on useful throughput. [[PROJECT REPORT - DC-013 - Testing the probability law and continuation state of a decoding round|The handoff tests]] show what a successor would have to preserve.
