---
title: "Compiling inference programs to CUDA with CTK"
aliases: ["Programmable inference DC-024", "When does an inference program become CUDA?"]
tags: [project, project-report, inference, speculative-decoding, compilers, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "e63eff8"
source_ticket: DC-024
---

# Compiling inference programs to CUDA with CTK

Suppose we want to multiply the score of every candidate token by 0.5 before sampling. The Qwen4 checkpoint in this experiment has 248,320 candidates. One verification round at width four produces 993,280 scores. The scores already reside in the GPU memory that the sampler reads. A useful implementation can operate there, leave the scores in place and return exactly the same kinds of results the application already receives.

The project uses Compiler Toolkit (CTK) to express compiler passes and NVIDIA's runtime compiler (NVRTC) to build device code. DC-024 adds a typed handler named `transform_logit`. It is the first inference handler in this project whose expression determines the instructions in a newly compiled CUDA kernel. The distinction matters for anyone tracing the code from `tk.ir` to the device. A host selector can change which GPU work runs. A logit transform changes the arithmetic performed by that work. [[PROJECT REPORT - DC-019 - Compiling a typed language for inference hooks]] describes the host compiler that this pass extends.

> [!summary] When compilation occurs
> CTK lowers the expression to a sequence of checked operations on the authoring machine. The worker generates CUDA C++ and calls NVRTC when it first binds a missing execution configuration. A resident configuration already owns its callable function. On the DGX Spark the first compilation took 26.850 ms. Returning to the first mode after running a second one took zero additional compilations and zero graph captures.

The experiment answered two separate questions. Direct execution and graph execution agreed across 73 paired requests. On a warmed counting task an unclamped multiplier delivered about 162 tokens per second, as did the programmed control. Adding a tight clamp changed the generated sequence and reduced throughput to 116 tokens per second. To interpret those results we need to follow the scores through sampling and speculative verification.

## The operation and its position in inference

The language model projects a hidden vector onto its vocabulary. The resulting real-valued scores are called **logits**. For a positive temperature $T$, in the simplified case with no filters or biases, the probability of token $i$ is

$$
p_i = \frac{\exp(z_i / T)}{\sum_j \exp(z_j / T)}.
$$

Multiplying every $z_i$ by the same positive $k$ has the same mathematical effect here as replacing $T$ by $T/k$. A request that needs only that distribution can already set the temperature. At zero temperature the engine selects a highest eligible score. Positive scaling preserves strict order in exact arithmetic, although finite precision can create ties. This makes an unclamped positive multiplier a useful experimental control.

A **clamp** restricts the score to an interval. It can map two distinct high scores to the same value, even in exact arithmetic. For example, write the transform as $f(z) = \min(2,\max(-2,0.5z))$. Consider one small row.

| Candidate ID | Score | After multiplication | After clamp |
|---|---:|---:|---:|
| 0 | −6 | −3 | −2 |
| 1 | 1 | 0.5 | 0.5 |
| 2 | 3 | 1.5 | 1.5 |
| 3 | 8 | 4 | 2 |

A bias of +1 on ID 0 now raises its score to −1. Applying that bias before the transform would give $f(-5)=-2$. The order is part of the program's meaning. The same ordering keeps a token mask effective. Applying a lower clamp bound after writing negative infinity as a mask could make that token eligible again.

During **speculative decoding**, a smaller draft model proposes a continuation. The target evaluates several positions together in a verification round. If an early proposal fails to match, scores for later positions may already have been computed even though the decoder discards those proposals. The width of a round counts positions evaluated, including the position for the target draw.

The existing host hook `before_sample` prepares row-specific sampling parameters, sparse edits and masks. The new device pass changes every dense score before the sampler consumes the plan. The draft model keeps its own behavior. The target distribution determines which draft tokens can be accepted. [[PROJECT REPORT - DC-007 - Defining the sampling distribution for speculative verification]] explains the sampling contract.

```mermaid
flowchart TD
    H["Target hidden states, m rows"] --> P["LM head projection to FP32"]
    P --> M["Generated map_logit on m × V scores"]
    M --> S["q4_program_sample"]
    B["Host sampling plan and grammar"] --> S
    S --> D["Target token IDs"]
    D --> F["First or ordinary token"]
    D --> R["Resolve verification round"]
    Q["DFlash2 proposal"] --> R
    R --> O["Deliver accepted prefix and target draw"]
```

Here $m$ is the number of rows evaluated and $V$ is the vocabulary size. The figure shows the mapped path. Without a map, the existing sampling or greedy path remains available.

## From a source declaration to an admitted operation sequence

The public fixture in `tools/decoding-compiler/programs/logits.inference` defines two specializations.

```text
program BoundScores {
  param factor: f32 = 0.5
  on transform_logit(s) {
    return clamp(s.value * factor, -2.0, 2.0)
  }
}

mode Half {
  use BoundScores(factor = 0.5)
  output text stream
}

mode Quarter {
  use BoundScores(factor = 0.25)
  output text stream
}
```

Each invocation of the expression has one free value, a finite binary32 score. The handler can multiply the current expression by a finite literal or a specialized `f32` parameter and clamp it between finite, ordered bounds. Each multiplier has magnitude at most one. A multiplication within that domain cannot overflow a finite input. A clamp returns a finite input or one of the finite bounds. Induction over the chain establishes that the result remains finite. Rounding and underflow are still possible.

The handler must contain at least one operation. The existing budget of 256 instructions applies across the program's handlers. It cannot address another score, inspect the token index, jump, modify state or emit events. A program may attach a separate observer to another hook. A composition can have one logit transform owner and a separate sampling-plan owner.

### The two CTK representations

`tools/decoding-compiler/inference.mjs` parses declarations, resolves parameter values and specializes each `use`. The parser delegates the expression to `parseLogit` in `logit.mjs`. Its deferred builder runs after the mode supplies the parameter values. This preserves the distinction between a declaration and its specializations.

The [compiler-toolkit submodule](https://github.com/go-go-golems/compiler-toolkit/tree/77ed3c7d9e241c78129c1a7efa9f8ce2c9ae08b4) is pinned at `77ed3c7`. The new module defines two intermediate representations with `tk.ir`. The first represents scalar values computed by the source expression. The second represents an ordered construction of device instructions. Both use the toolkit's single static assignment representation. In this representation each value has a single definition. A use refers to a specific previous definition.

The following is a schematic rendering of Half. The right-hand column gives the operation emitted for each left-hand definition.

```text
logit IR                            device-ops IR
v0 = score()                        a0 = start()
v1 = scale(v0, 0.5)                 a1 = mul(a0, 0x3f000000)
v2 = clip(v1, -2.0, 2.0)            a2 = bound(a1, 0xc0000000, 0x40000000)
return v2                           return a2
```

The `tk.lower(point, device, 'logit-device')` rules in `logit.mjs` perform this translation. The compiler runs `tk.std.verifySSA` before and after lowering. Executing the lowered builder with `target.run('map', [])` creates an instruction list. At that time it has no model data. The arithmetic on the scores will execute later on the GPU.

For Half, the two serialized instructions are

```json
[
  {"line":4,"op":{"mul_bits":1056964608}},
  {"line":4,"op":{"clamp_bits":[3221225472,1073741824]}}
]
```

The operands are unsigned integers containing the exact bit patterns of the binary32 constants. The value 1,056,964,608 is the decimal spelling of `0x3f000000`, the representation of 0.5. The integer is never used as the multiplier itself. The compiler also uses these bits in the specialization key. JSON number serialization alone would conflate positive and negative zero. Source lines assist diagnosis and have no effect on code identity.

### Why the server checks the instructions again

An operator can submit a compiled definition directly, including as part of an inline composition. A successful run of the Node compiler therefore cannot establish the validity of a request at the server. `crates/inference-programs/src/lib.rs` checks versions, hook placement, instruction count and shadow restrictions. `LogitMap::check` in `crates/inference-programs/src/logit.rs` reconstructs each float, validates the numeric constraints and accepts only multiply and clamp. For example, the integer 2,139,095,040 encodes positive infinity and fails the multiplier check.

A successful admission produces an immutable shared array of `LogitOp` values. The catalog checks incompatible owners during composition. The session exposes the selected revision and map through `Session::logit_map`. The host interpreter never receives a score to interpret. The process-wide control socket does not accept this hook.

There is a useful distinction between the two verification steps. CTK checks the structure of the expression being lowered. Rust checks what the engine actually received and controls which operations can reach the CUDA emitter. The shared fixture `crates/inference-programs/tests/logits.json` tests the agreement between the two sides.

## Where the CUDA kernel comes from

The worker enters `Qwen4Cuda::bind_execution` before generating the first token. It resolves routing and activation hooks, obtains the session's map and asks `ModeGraphs::select` for the corresponding execution configuration. Only a miss with a map calls `LogitKernel::compile`. Publishing a mode by itself does not perform a device compilation. An operator can use a warmup invocation to pay that cost before a latency-sensitive turn.

The Rust emitter in `crates/cuda/src/logit_jit.rs` owns the source template, function name, types, indexing and compiler options. Only fixed-width hexadecimal operands vary inside the two instruction forms. The following excerpt uses the measured Half specialization. The full source, including the layout assertions and diagnostic line directive, is preserved in the device test receipt.

```cpp
struct Args { float *scores; unsigned rows, vocab; };
extern "C" __global__ void map_logit(Args a) {
    unsigned long long i =
        (unsigned long long)blockIdx.x * blockDim.x + threadIdx.x;
    if (i >= (unsigned long long)a.rows * a.vocab) return;
    float x = a.scores[i];
    x = __fmul_rn(x, __uint_as_float(0x3f000000u));
    {
        float l = __uint_as_float(0xc0000000u);
        float h = __uint_as_float(0x40000000u);
        x = x < l ? l : (x > h ? h : x);
    }
    a.scores[i] = x;
}
```

Each thread owns one element of the contiguous score matrix. The launch uses the sampler's block size of 256 threads and rounds the block count up. The index comparison protects the last partial block. The device computes offsets and the row product in 64 bits. On the host, `LogitMapArgs::checked` checks the required byte count against the allocation before projection. The by-value argument is 16 bytes, with one eight-byte pointer and two four-byte dimensions. Rust checks the offsets. The generated CUDA checks field sizes, alignment and total size.

`__uint_as_float` reinterprets the operand bits. `__fmul_rn` specifies round-to-nearest multiplication. The clamp returns the input itself when it compares equal to a boundary. This matters when the compared zeros have different signs. The emitter preserves the operation sequence and requests `--ftz=false` so subnormal arithmetic is included in the bitwise test.

The worker loads the [NVRTC compilation API](https://docs.nvidia.com/cuda/nvrtc/index.html#group__compilation) lazily through `cudarc`. On the GB10 it requests `-arch=sm_121`, compiles the source and retrieves a **cubin**, a binary module for that device architecture. `Module::from_cubin` in `crates/cuda/src/runtime.rs` loads it with `cuModuleLoadData`. `Module::function` resolves `map_logit` with `cuModuleGetFunction`. These are [CUDA driver module operations](https://docs.nvidia.com/cuda/cuda-driver-api/group__CUDA__MODULE.html). The resulting `Function` retains shared ownership of the module. Generated and statically built kernels use the same driver launch implementation in `Kernels::launch_function`.

The feature requires a suitable NVRTC shared library on the worker when a map misses the cache. Ordinary programs do not invoke that loader. The Spark trial compiled deliberately invalid internal source and checked the compiler diagnostic. The unavailable-library branch was exercised with a simulated negative presence check. The device had NVRTC installed throughout the experiment.

## Executing the first draw and verification rows

The placement in `crates/cuda/src/qwen4_runner.rs` determines whether every target draw sees the expression. At temperature zero a request may ordinarily use a greedy head. A map must select the programmed head even in a mode with no `before_sample` handler. Otherwise a valid definition could compile and remain unused.

```text
bind the request and choose its execution configuration
programmed = has_map or has_before_sample or has_grammar_cursor

for each required target projection:
    project hidden states into the runner's FP32 score buffer
    if the selected configuration has a map:
        enqueue map_logit on that stream
    enqueue the programmed sampler on that stream
    after completion, check the sampler's row errors
    account for the completed head and its projected rows
```

The critical call sites are `prefill_first` for the first output, `program_token` for one-row draws and `launch_df2_round` for a verification block. All mapped cases reach `launch_sampled_head`. The score buffer stays on the GPU. Stream ordering makes the projection visible to the map and the map visible to `q4_program_sample`. That kernel uses `sample_rows_f32<true>` in `crates/cuda/cu/inkling2_mtp.cu`. It applies the sparse plan, applies any live grammar restriction and makes the draw.

A **CUDA graph** records a sequence of GPU operations and their dependencies so the worker can launch the sequence again. In this runner a captured verification graph contains the projection, generated launch and sampler. Capturing a graph records those operations once. Replaying it does not execute the Rust code that recorded the nodes. For this reason `completed_head` updates the counters after synchronization and row checking, outside graph construction.

Let $s$ be the number of one-row draws, including the first draw and any ordinary tail. For $r$ completed verification rounds with widths $w_j$, the counters satisfy

$$
\text{heads}=s+r, \qquad
\text{rows}=s+\sum_{j=1}^{r} w_j.
$$

The difference $\text{rows}-\text{heads}$ is the sum of $w_j-1$ over the rounds. This gives a check that works even when the last portion of the request uses ordinary decode. In one trial a 4,092-token prompt in a 4,096-token context left room for three output tokens under the server's context reservation. There were three heads, three rows and zero rounds. Counting only one first token plus verification rounds would have missed two launches.

A typical 32-token control run took one first draw and eight rounds of width four. The head evaluated 33 positions. The last round delivered only three tokens because the requested output count had been reached. A callback count, a row count and a count of matched draft positions measure different events.

## The lifetime of a compiled function

There are three separate identities in a running request.

| Identity | What it determines | Example |
|---|---|---|
| Publication revision | Which program the catalog admitted for this invocation | `Pinned@19` |
| Execution configuration | Which device function and compatible set of graphs are resident | Multiplier and clamp bits, route configuration, activation descriptor and scale bits |
| Graph variant | Which captured sequence within that configuration applies | Width four, short context, programmed head, no confidence output |

The runner holds the selected configuration and its most recently used alternative. Two entries are the existing policy described in [[PROJECT REPORT - DC-020 - Measuring the cost of switching inference modes on a DGX Spark]]. Equivalent operations can reuse an entry across source-line changes or publication revisions. A different multiplier can require a new entry even when the grid and graph shape are identical.

```mermaid
sequenceDiagram
    participant C as Catalog
    participant W as Qwen4 worker
    participant G as ModeGraphs
    participant J as NVRTC and CUDA driver
    C->>W: Pinned Half
    W->>G: Select A
    G->>J: Compile and load A
    J-->>G: Function A
    W->>G: Store verification graph using A
    C->>W: Pinned Quarter
    W->>G: Select B
    G->>J: Compile and load B
    J-->>G: Function B
    W->>G: Store verification graph using B
    C->>W: Pinned Half
    W->>G: Select A again
    G-->>W: Resident function and graph A
```

A graph contains a reference to the function captured in its nodes. Retaining the cubin bytes alone would not keep that loaded function alive. In `crates/cuda/src/mode_graphs.rs` each entry owns the graph collection followed by its optional kernel. Rust drops those fields in declaration order, so the graphs are released before the function can release its module. The runner owns the buffers through graph retirement. A new compilation is attempted before retiring the previous configuration. A host test injects a failed third compilation and checks the release sequence.

### Editing a mode while a request is queued

The live test started a longer generation and waited for a token. It then admitted `Switch@20`, published a replacement and unloaded the old mode followed by its program. Closing the first stream released the worker. The server logged one delivered token and a disconnect in each run.

| Request | Pinned definition | First eight delivered IDs |
|---|---|---|
| Queued `Switch@20` | `Pinned@19`, scale then clamp | 0, 0, 0, 0, 0, 0, 0, 0 |
| Replacement `Switch@22` | `Pinned@21`, scale only | 16, 15, 15, 220, 16, 15, 16, 220 |
| Republished `Switch@24` | `Pinned@23`, identical scale | 16, 15, 15, 220, 16, 15, 16, 220 |

The first request waited 25.447 ms in the graph run and retained its originally admitted definition after removal. The last request reported a new revision and reused the resident code. In a separate test, changing only the observer also permitted reuse.

The choice of test input mattered. The first attempt compared the clamped expression with multiplication by zero. Both returned eight zeros. The revision records distinguished them, but the output did not demonstrate a change in arithmetic. The revised comparison used an unclamped multiplier. This is also why the independent score comparison below is essential.

## What the Spark measurements establish

The integrated test used a DGX Spark with an NVIDIA GB10, driver 580.178.04, NVRTC 13.0, a Qwen4 MoE safetensors target and its DFlash2 draft. The server ran with a single slot, 4,096 context positions and a prefill chunk size of 512. The test used a separate loopback server and synthetic prompts. The driver version and digests of the two model configuration files appear in `08-device.txt`. Those digests identify the configurations only.

### Exact score and sampler checks

The isolated Rust test consumes the compiler's JSON fixture. It builds two kernels, runs A, B, A and checks both direct and captured launches. It cycles through inputs including signed zeros, subnormal values, clamp endpoints and the largest finite positive float. The test computes expected binary32 results independently in Rust and compares every resulting word. The vocabulary sizes of 255, 256 and 257 exercise both sides of a 256-thread launch boundary for one row.

The count is $(1+2+4+8+12+16)(255+256+257)\times 3\times 2=198{,}144$ score comparisons. Every word matched. The adjacent guard words stayed intact. A separate four-row test supplied the existing sampler with precomputed scores, then compared it with the same sampler after the generated pass. The chosen IDs were `[3, 1, 0, 3]` and the error words were `[0, 0, 1, 0]` for the control, direct launch and graph. The third row deliberately had no eligible token. Its error word is the relevant result.

The full server test ran once with graph execution enabled and again with `Q4_NO_GRAPH=1`. Each process completed 73 requests plus one intentional disconnect. The offline comparison matched all 73 pairs on token IDs, round positions, resolved widths, matched counts, callback counts, usage and finish reason. It also checked map revisions, reuse, heads and rows. The seed was 42. One exploratory pair used temperature 0.7. Both variants produced the same sequence on the counting prompt. A single identical seeded sequence cannot establish distributional equivalence.

### Setup costs

The graph-enabled run used Half, Quarter, Half, Identity, Quarter. Times are host microseconds for the individual request. Capture includes instantiation of the entire verification graph. Upload includes the subsequent stream synchronization.

| Mode | Reuse | Compile | Load | Capture | Upload | Heads | Rows |
|---|---|---:|---:|---:|---:|---:|---:|
| Half | No | 26,850 | 89 | 1,921 | 336 | 13 | 49 |
| Quarter | No | 18,034 | 93 | 1,790 | 335 | 15 | 57 |
| Half | Yes | 0 | 0 | 0 | 0 | 13 | 49 |
| Identity | No | 17,104 | 85 | 1,299 | 328 | 9 | 33 |
| Quarter | No | 15,910 | 89 | 1,289 | 332 | 15 | 57 |

Each binary in this sequence occupied 5,472 bytes. That figure excludes driver allocations, model memory, scratch buffers and graphs. Identity displaced Quarter because Half had just been selected. The final Quarter request therefore compiled again. An operator alternating among three distinct configurations should account for this cost even if every mode remains published. The 43-token prompt had no cache hit on the first request and a complete hit on the subsequent four. Prompt reuse and function reuse are independent.

### Time for the device pass

The CUDA event test used the actual vocabulary size and an input of 3.0 in every position. It copied the input before recording the start event and checked that the first transformed element was 1.5 after each series. Each series had one warmup and 31 measurements. The central value and the medians of the lower and upper halves describe the observed spread. Each graph in this test contains only the map.

| Rows | Direct median, µs | Replay median, µs | Replay middle half, µs |
|---:|---:|---:|---:|
| 1 | 4.096 | 4.064 | 4.000–4.160 |
| 4 | 8.544 | 8.576 | 8.352–8.704 |
| 8 | 14.400 | 14.336 | 14.240–14.464 |
| 12 | 29.792 | 29.632 | 29.408–30.112 |
| 16 | 55.392 | 55.424 | 55.136–56.064 |

A full read and write of the FP32 matrix account for $8mV$ logical bytes. At width four that is 7,946,240 bytes. Cache residency and compiler optimization affect physical traffic. Timing this nontrivial pass avoids relying on a multiplication by one to force a read and write. The timings describe an isolated stream interval with recently populated data. They do not measure memory bandwidth during inference.

### Warm request cost and output quality

The live comparison used the prompt “List every integer from 100 through 200 in order, separated by spaces.” Each timed request reused all 43 prompt tokens, requested 32 output tokens and used temperature zero. The width selector chose four when available. The comparison program wrote the original temperature back through `before_sample`. This kept the programmed sampler active with unchanged settings.

Each comparison warmed both modes and ran six pairs, three in each order. In the graph-enabled run all timed calls used already prepared graph variants. The table reports median client throughput and the median of the six within-pair differences in worker `run_us`. A positive difference means that the variant took longer. Each row has its own set of control observations.

| Variant | Control tokens/s | Variant tokens/s | Paired change, µs | Range, µs | Different traces |
|---|---:|---:|---:|---:|---:|
| Native greedy | 162.01 | 162.86 | −1,021 | −2,464 to +15 | 0/6 |
| Multiply by 1 | 162.28 | 162.34 | −61 | −13,566 to +1,945 | 0/6 |
| Multiply by 0.5 | 162.25 | 162.26 | +207.5 | −652 to +1,097 | 0/6 |
| Multiply by 0.5 and clamp to ±2 | 162.09 | 116.02 | +78,039 | +74,204 to +79,294 | 6/6 |

Throughput divides delivered tokens by client time from the request through its completion event. The paired differences use the worker's service interval, which excludes queueing. A median of differences need not equal a difference of medians.

The scale-only difference was small relative to the observed variation. In direct mode its median difference was +1,153 µs, with a range of +240 to +2,784 µs. These measurements provide no evidence of a throughput improvement.

The clamp produced repeated token ID 0. The programmed control used eight rounds and 33 projected rows. The clamp used twelve rounds and 49 rows. The extra 78 ms includes the extra target and draft work associated with the changed sequence. For comparison, twelve isolated four-row map replays at the measured median plus one direct single-row launch total about 107 µs. Adding isolated medians is only a scale estimate. It cannot attribute time inside a full model graph.

For the scale-only graph panel, the median queue time was 176.5 µs and the first delivery event arrived after 4.233 ms. The median gap between delivery events was 10 µs, while the 90th percentile was 24.219 ms. Several IDs can arrive together after a single verification round. Client event gaps describe how the stream arrives. They cannot serve as per-token GPU timings. [[PROJECT REPORT - DC-023 - Streaming code and verification events in Relay]] describes the same distinction at the display layer.

## Running and inspecting a mode

Use a single-device Qwen4 HF CUDA server with the inference API enabled. The operator access file and server flags are documented in `tools/decoding-compiler/INFERENCE.md`. The following example is a useful starting point for chat because it avoids the tight clamp used in the arithmetic fixture. Save it as `scale.inference`.

```text
program Scale {
  param k: f32 = 0.5
  on transform_logit(s) { return s.value * k }
}
mode Scaled { use Scale output text stream }
```

From `tools/decoding-compiler`, compile it with `node inference.mjs scale.inference > scale.json`. With an authenticated operator `infer.Client` named `owner`, install the document and run two calls.

```python
import json
from pathlib import Path

pins = owner.install(json.loads(Path("scale.json").read_text()))
for call in (owner.warmup, owner.infer):
    for event in call(mode=pins["Scaled"], input="Count from 100 to 200.",
                      temperature=0.7, max_tokens=32, seed=42):
        if event["type"] == "inference.start":
            print(event["mode"]["ref"], event["programs"])
        if event["type"] == "inference.complete":
            print(event["execution"]["logit_map"])
```

Warmup executes a real generation. Compare the program revision on entry with `execution.logit_map.revision` at completion. Check `reused`, `compile_us` and `load_us` separately from `capture_instantiate_us` and `upload_sync_us`. A resident function can still require a new graph variant. Check `heads` and `rows` for work performed in this invocation. The enclosing `execution.captures`, `replays` and `evictions` counters accumulate across requests.

Relay uses the same compiler in `workbench/server/catalog.ts`. Save the file in the watched programs directory, select Scaled, then inspect **Metrics → Results → Usage & GPU execution** with operator access. Editing the factor creates a new definition for a subsequent turn. The catalog regression test changes the Half factor while holding its original revision and checks that Quarter keeps its reference. The live measurements in this report used the Python client. The workbench test exercised compilation and publication with a simulated engine.

## Reproducing the evidence

Use branch `research/decoding-compiler`. Commit `bdcbcff` adds lowering and admission, `a6b40e0` adds runtime compilation, `f5bb1db` integrates the Qwen4 head and `15303ff` records the qualification. Commit `e63eff8` adds the failed-compilation cache assertion. The test data live in the DC-024 ticket.

```sh
s=ttmp/2026/12/20/DC-024--compile-inference-programs-to-cuda-with-ctk/scripts
python3 "$s/07-compare.py"
node --test tools/decoding-compiler/*.test.mjs
cargo test --offline --locked -p inference-programs
cargo test --offline --locked -p cuda --lib mode_graphs::tests
```

The first command needs only Python and the archived files. The ticket index gives the CUDA release build and live rerun commands. Read `04-live.inference` beside its emitted `05-live.json`, then `06-live.py` beside `graph.jsonl` and `direct.jsonl`. The independent Rust fixture and event measurements are in `crates/cuda/src/logit_jit/tests.rs`. The design and implementation diary record the earlier standalone probe separately from the integrated experiment.

## What the result permits

An operator can now change a bounded score expression without rebuilding the inference binary. The next invocation can compile the new arithmetic, a queued invocation can retain the old definition, and a returning mode can reuse its function and graphs. The cost of that flexibility is visible in the completion record.

The experiment covers one GPU architecture, one model and draft pair, one slot and a small set of synthetic prompts. It establishes exact arithmetic on the tested inputs and consistent direct and captured execution for the recorded shapes. It gives no estimate of application-wide quality. In particular, the Half fixture is unsuitable as a default chat mode.

The strongest next performance experiment would keep the score transformation fixed and compare this separate pass with a fused sampler on the same rows. Changing the mapping and comparing generated throughput alone cannot answer that question. The existing kernels still perform sampling, routing and activation processing, and the host still makes scheduling decisions. Only the bounded scalar expression generates new device code.
