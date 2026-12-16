---
title: "Lunatic Local — Qwen4 CUDA Vision on RTX PRO 6000 and DGX Spark"
aliases:
  - Lunatic Local RTX study 4
tags: [project, project-report, playback, cuda, inference, blackwell, vision]
type: project-report
status: complete
created: 2026-12-15
repo: /Volumes/SSD/code/others/lunatic-local
source_ticket: RTX6-016
---

# How Qwen4 uses image and video inputs on two Blackwell GPUs

A 320 by 320 image produces 100 positions in the Qwen4 language sequence. A second image of the same size produces the same number of positions, and all 100 placeholder IDs can be identical. If a server keys its state only by those IDs, changing an image from red to blue can leave the cache key unchanged. This observation connects a model architecture question to a serving correctness question. Both must be answered before interpreting a latency result.

A vision request has two distinct sequences. The first is a rectangular grid of image patches. Within one image the vision transformer can attend to every other patch. The second is a causal sequence of text and projected visual rows. The language model must see the appropriate preceding rows, with a position system that distinguishes a patch's row and column. A successful implementation needs both the correct values and the correct positions.

The experiment covers the RTX PRO 6000 workstation, compute capability 12.0, and the DGX Spark, compute capability 12.1. The original control is `1d8167c` on `rtx-pro-6000`. The earlier RTX6-014 server receipt in scripts/qualified-q4gg-http.txt records the control. The loaded model identifies itself as Qwen4-35B-A3B and reports `vision: false`. The CUDA loader returned before projector discovery. The chat template could also emit an ordinary video placeholder without ever decoding pixels. Those observations identify separate defects.

The measured result was 151.5 ms for a two-second clip on the RTX and 516.2 ms on the Spark using the same quantized model and prompt. Reversing the order of the scenes reversed the answer on both systems. These are single loopback observations for a simple diagnostic task. The last section explains what can and cannot be inferred from them.

## Scope and evidence

The supported target is a single GPU running Qwen4-35B-A3B, with the Qwen3VL-style 27-layer projector that produces 2,048 features per merged position. The two language loaders are the native Hugging Face directory and the GGUF model with its existing sidecar. Use one slot, a local trusted projector file, valid tokenized text, and a combined prompt and output budget within the configured context. The media boundary accepts untrusted bytes. Validate these before committing GPU resources.

- A still image uses the server's existing inline PNG, JPEG or WebP path. Multiple images appear in the order of their content blocks.
- A video uses inline base64 MP4 in a chat content block. It has a video track, a finite duration, and no dependency on external media. The decoder samples frames in time order. Audio is outside this interface.
- The final qualification section distinguishes implemented routes from the configurations actually run. A capability bit describes the active server. A model name alone does not establish that a projector was loaded.

The smallest implementation for still images would invoke the existing Vulkan encoder and copy its results to CUDA. That approach would require Vulkan cooperative matrices, a second device setup and a Vulkan build on both hosts. Instead, share the existing Rust image transforms and GGUF metadata and use the CUDA runtime already owned by the text runner. Both targets compiled a minimal FP16 matrix-multiply probe and decoded a two-frame 128 by 128 MP4 through FFmpeg's seekable file descriptor protocol. The observed byte count was 98,304, exactly two RGB frames.

## Request flow and ownership

```mermaid
flowchart TD
  A[HTTP content blocks] --> B[Text and ordered media]
  B --> C[Image decoder]
  B --> D[MP4 demux and bounded frame sampling]
  D --> E[Pairs of frames]
  C --> F[Patch preparation]
  E --> F
  F --> G[CUDA vision transformer]
  G --> H[Projected feature rows]
  B --> I[Tokenized text chunks]
  H --> J[Prompt assembly]
  I --> J
  J --> K[Embedding substitution and three coordinates]
  K --> L[Qwen4 causal prefill]
  L --> M[Decision logits]
  L --> N[Streaming decode]
```

Read the Rust code in the same order as a request. `crates/cli/src/main.rs` receives `--mmproj` and `--no-mmproj`. The server in `crates/serve/src/lib.rs` selects a specific CUDA graph. Its `supports_vision` method supplies the capability exposed by `GET /v1/models` and `GET /health`. A blocking task holds the engine mutex while projecting media. The scheduler later acquires it for language inference. The queued job owns the intervening CPU feature vectors. This serialization matters because successive requests use the same scratch buffers.

The parser in `crates/serve/src/http.rs` splits incoming content into text and media. The image marker `IMAGE_SENTINEL` records where a visual sequence belongs. For N visual sequences the final prompt has N + 1 text chunks, including possible empty chunks on the ends. The tokenizer encodes the delimiters. A placeholder is never a substitute for a projected row. If a video expands into several temporal patches, each patch needs its own position in that sequence.

```text
text[0]  <|vision_start|>  visual rows A  <|vision_end|>
text[1]  <|vision_start|>  visual rows B  <|vision_end|>  text[2]
```

The engine has two outputs to support. `chat_tokens_mm` streams generated IDs to a callback. `eval_logits_mm` returns the last vocabulary row to the decision scorer in `crates/serve/src/decisions.rs`. Both consume the same prompt assembly. A vocabulary logit is a score before normalization. Decision questions need the scores of all candidate labels, even when the winning label could be found with argmax.

## Weight formats and device memory

The text sidecar contains quantized language tensors. The projector is a separate GGUF with floating-point weights and a different set of tensor names. Keep the text sidecar across runs. `scripts/01-projector.py` reuses the manifest and digest checks from RTX6-012 and GB10-011. For the pinned Unsloth revision `3260a77d6f04ad2a5b227b1915b6a1d148140fad`, the F16 projector contains 899,283,200 bytes. The verified SHA-256 digest is

```text
3805de49141d2695d7d399ec67766b9f9d9b5f7b00050c1f3e78b3793be77ac6
```

`crates/model/src/vision_input.rs` supplies `VisionConfig::from_gguf`, `PatchProcessor` and `EncodedImage` independently of Vulkan. The CUDA loader in `crates/cuda/src/vision.rs` checks the architecture, feature dimensions, number of heads and tensor sizes before launching fixed-shape kernels. Matrix weights use FP16. Biases, normalization parameters, residuals and accumulated products use FP32. The output embeddings are row-major floats. Their element count must be exactly the visual token count times the language hidden width.

| Symbol | Meaning | Value on the pinned checkpoint |
|---|---|---:|
| P | Patch edge in pixels | 16 |
| K | RGB components per patch, 3 × P × P | 768 |
| E | Vision hidden width | 1,152 |
| D | Head width, E divided by 16 heads | 72 |
| F | Intermediate MLP width | 4,304 |
| H | Language hidden width | 2,048 |
| S | Position table edge, square root of 2,304 | 48 |

An image resized to 320 by 192 has 20 by 12 patches. The spatial merger groups 2 by 2 patches, giving 10 by 6 language positions. The prompt gains 60 feature rows and the surrounding delimiters. The resulting FP32 feature buffer is 60 × 2,048 × 4 = 491,520 bytes. Use this arithmetic to check a shape before reading a kernel trace.

## Image preprocessing and temporal convolution

The existing processor resizes to multiples of 32 so both the patch convolution and the merger divide evenly. It uses the original Qwen pixel budget, then normalizes each RGB component by the checkpoint's mean and standard deviation. The learned position table is interpolated with aligned corners. Packing enumerates merged rows and columns first and then the four neighbors inside a group. A later reshape can therefore combine four consecutive rows without a transposition.

The projector contains two different convolution slices. For a patch vector x from each frame, the initial hidden row is

```text
h = position[y,x] + patch_bias
h += patch_weight_0 × frame_0_patch
h += patch_weight_1 × frame_1_patch
```

For a still, both frame inputs refer to the same pixel data. Summing the two matrices before multiplication is valid for a repeated frame, up to rounding. Doing that for a video discards the temporal distinction. Keeping both weights allows the same implementation to process a still or an ordered pair. The regression test compares a still with an explicit duplicate, then reverses two different frames.

## Following one vision transformer layer

The CUDA source `crates/cuda/cu/qwen4_vision.cu` is compiled by the existing CUDA build script. Use the same stream for dependent launches. The compiler's grid-constant argument requires matching Rust and C layouts. `VisionArgs` consists of five device pointers, three integers and one floating-point parameter. Its size is 56 bytes.

```text
for layer in projector.layers:
    z = layer_norm(h, layer.ln1)
    q, k, v = split(linear(z, layer.qkv))
    rotate q and k using patch y and x
    attention = softmax(q @ transpose(k) / sqrt(72)) @ v
    h = h + linear(attention, layer.out)
    z = layer_norm(h, layer.ln2)
    h = h + linear(gelu(linear(z, layer.up)), layer.down)
z = layer_norm(h, projector.post_norm)
groups = reshape(z, rows / 4, 4 * 1152)
output = linear(gelu(linear(groups, merger_0)), merger_2)
```

The attention kernel owns one query and one head per thread block. It subtracts the maximum score before exponentiation. It stores just the scores for that query in shared memory. The full square attention matrix would require 16 × 2,304² floats at maximum size. The existing vision capacity allows one row to fit in 9,216 bytes. For the head rotation, the first 18 pairs use the vertical position, and the next 18 use the horizontal position. The reference implementation is `crates/vk/shaders/vit_ops.comp`.

The dense projection uses a native 16 by 16 by 16 warp matrix operation. The existing quantized language kernels generally take BF16 or quantized input. The vision path needs FP16 operands, FP32 output, bias and optional residual accumulation. Its output widths are multiples of 16, including the 4,304-wide intermediate. Input allocations round the row count up to a tile boundary. Only real rows contribute to attention or appear in the output. The 64 by 64 fixture checks the partial final tile of the merger.

## Implementing language prefill

The language side uses hyper-connections, abbreviated HC. A single word embedding is broadcast to multiple residual streams. Each stream must receive the same projected image row at a visual position. The early per-layer embedding branch, abbreviated PLE, also consumes a token ID and the preceding token history. Keep a valid image ID in that history even though the corresponding ordinary word embedding is replaced. In particular a placeholder ID and the image feature vector have different jobs.

```text
logical = 0
for each text chunk and its following image, if present:
    for id in chunk:
        append id and (logical, logical, logical, no_feature)
        logical += 1
    for each merged visual row in raster order:
        append PLE image id and (logical, logical+y, logical+x, feature_index)
    logical += max(image.width_in_rows, image.height_in_rows)
for each remaining address in the context:
    append (logical, logical, logical, no_feature)
    logical += 1
```

The attention cache uses the physical sequence index. In the 10 by 6 example it advances by 60 across the image. Rotary position advances by 10. If the first feature occupies address 100 with logical position 100, the bottom right feature occupies address 159 with coordinates (100,105,109). The next text token occupies address 160 with coordinates (110,110,110). Adding the scalar KV address to every rotary phase produces the wrong text position for the entire continuation.

Use the same interleaving as `apply_partial_imrope` in `crates/vk/shaders/qwen4_qsa.comp`. For the 32 pairs of the 64 rotated dimensions, pairs 1, 4, …, 31 use the row coordinate and pairs 2, 5, …, 29 use the column coordinate. The other pairs use the temporal coordinate. Both members of a pair must use the same angle. Apply the transform to query, key and sparse indexer query. Preserve physical addressing for masks, ring buffers and block selection. Match the reference indexer's scalar pooled-key convention at the end of a four-row group.

| Operation | GGUF / QSC | Native HF |
|---|---|---|
| Token placement | `launch_stage_entry` | `forward_body` |
| Residual element type | FP32 | BF16 |
| Rotary preparation | `qwen4_ops.cu` | `qwen4_qsa.cu` |
| Chunk traversal | `prefill` | `prefill_body` |
| Last-row scores | `read_local_logits` | `eval_logits` |
| Continuation | `generate_stream` | `generate_inner` |

Read the GGUF functions in `crates/cuda/src/qwen4.rs` and the native HF functions in `crates/cuda/src/qwen4_runner.rs`. The kernels are under `crates/cuda/cu`. `crates/cuda/src/params.rs` mirrors the device structures. Verify both size assertions whenever adding a pointer. The shared Qwen3.5 kernels must receive a null coordinate pointer.

### Request lifetime and prefix identity

A text cache key consists of IDs. Two different images of equal size have exactly the same placeholder IDs. An ID-only hit can therefore produce a correct-looking answer about the previous image. Start each visual request from reset state, retain the coordinate table through the final decode call, and discard visual state before accepting the next text request. Proving safe reuse would require the media identity, position layout and preprocessing options in the key. Isolation is the simpler correct implementation for this release.

The text CUDA graphs also capture kernel arguments. Replaying an existing graph can omit the new position pointer, and capturing a graph during a visual request can retain a pointer after its owner is freed. Use eager launches for the visual request and leave the existing text graphs reusable. Keep speculative proposals off for the visual sequence until the draft's rotary positions and captured activations have independent replay coverage. Ordinary text keeps its current policy.

## Video as a sequence of temporal patches

Use `video_url` with an inline `data:video/mp4;base64,...` payload. A video file requires demultiplexing, decode, sampling, the temporal projection and an ordered set of prompt spans. A literal `<|video_pad|>` by itself passes no pixel information to attention.

The [Transformers Qwen3-VL processor](https://github.com/huggingface/transformers/blob/main/src/transformers/models/qwen3_vl/processing_qwen3_vl.py) provides a reference for grouping two sampled frames and labeling each span with the midpoint time. This is the processor convention used for this implementation. Keep the two ordered slices of the Qwen4 projector. With two samples per second one complete temporal patch represents a second of source time. Duplicate an odd final frame for projection and label it with the time of that sample.

```text
frame timeline       0.0      0.5      1.0      1.5
temporal inputs     [ first, second ] [ third, fourth ]
timestamp                0.25              1.25
language sequence   time A, grid A, time B, grid B, question
```

A subprocess must receive a fixed executable argument list and a local descriptor. Do not pass a request-supplied URL to a decoder. Limit accepted media bytes, decoded frame dimensions, sample count and elapsed work. The context must also fit after visual expansion. For longer clips use a smaller decoded grid or a lower sampling rate, with each timestamp computed from its actual sample position. A blind truncation of the final frames would give misleading answers about events near the end.

## Review in dependency order

1. Check projector identity, run the standalone GPU test on each host and record dimensions, numerical summary and time.
2. Test a single colored image, a different image at the same shape, and both together in reversed order. The question should require a visible difference. Check the next text request after the visual prompts.
3. Test an ordered video with two visually distinct scenes and the reversed clip. Reject malformed media before it can become a successful text-only request.
4. Check the logits API, sampling, callback cancellation, and the existing text regressions. Record which tests require GPU hardware and which run on a laptop.

## Baseline projector measurements

Both hosts passed `cargo test --release --locked --features cuda -p cuda --test qwen4_vision -- --ignored --nocapture` with `QWEN4_MMPROJ` set to the pinned projector. These timings include image decoding, host preparation, scratch allocation, projection and device readback. They exclude weight loading and language prefill. One pass per size is a functional measurement. The Spark also had resident workloads.

| Red input | Visual rows | RTX ms | Spark ms | RMS on both |
|---|---:|---:|---:|---:|
| 64 × 64 | 4 | 4.04 | 9.99 | 0.051618 |
| 320 × 192 | 60 | 14.21 | 57.57 | 0.041735 |
| 768 × 768 | 576 | 448.33 | 2469.43 | 0.042936 |

The repeated-frame equality and frame-order tests passed on both architectures. Matching RMS values are a useful cross-check. They do not establish componentwise identity. The end-to-end tests below check whether the generated text follows the media.

## Reading the memory accesses in attention

In the first kernel a thread computed one entire dot product. For a fixed head the key of patch i starts at a stride of 3 × 1,152 floats from the key of patch i + 1. At a particular instruction the 32 threads of a warp therefore read addresses spaced 13,824 bytes apart. All 72 components are needed eventually, but the requests from adjacent threads cannot be combined into a contiguous read.

The revised kernel assigns eight consecutive lanes to each key. Eight FP32 values occupy a 32-byte memory sector. A head of width 72 divides exactly into nine such sectors. The query comes from shared memory. The eight lanes add their partial sums with three XOR shuffles. One lane stores the score. Four keys fit in a warp, and the 2 × 2 merger guarantees that the raw patch count is divisible by four. This last property allows the final active warp to use a full participation mask.

```text
warp lanes        0..7       8..15      16..23      24..31
assigned key       i          i+1         i+2         i+3
first read       K[i,0:8]   K[i+1,0:8]  K[i+2,0:8]  K[i+3,0:8]
next read        K[i,8:16]  K[i+1,8:16] ...
reduction          +4         +2          +1    within each group of eight
```

The simplest alternative was to retain the serial dot product. Its summation order is easy to inspect and the small RTX input showed no benefit from the new mapping. The large inputs justified the change. A separate transposition of the entire QKV tensor would add a read, a write and another buffer. The grouped read solves the observed access problem within the existing kernel.

| Input | RTX serial ms | RTX grouped ms | Spark serial ms | Spark grouped ms |
|---|---:|---:|---:|---:|
| 64 × 64 | 4.04 | 4.04 | 20.35 | 9.74 |
| 320 × 192 | 14.04 | 11.83 | 67.26 | 38.51 |
| 768 × 768 | 448.45 | 239.34 | 2,886.85 | 1,508.51 |

This table comes from a fresh baseline followed by the grouped version. The earlier table records the first successful projector run. The two Spark baselines differ substantially, especially for tiny grids. Read the large-grid ratios of 1.87 and 1.91 as observed speedups in this experiment. A latency distribution requires repeated, interleaved trials at a controlled load.

Changing the reduction order changes rounding. At the largest size, the root mean square of the output changed from 0.04293598 to 0.042936455. The two devices agreed to the printed precision for each kernel. The same-frame equality test is exact within one implementation. The data here establish neither bitwise equivalence between implementations nor a general accuracy threshold.

## Media admission and resource accounting

The input contract for video is a self-contained MP4 with an initial file type box, a first video track of known finite positive duration and a codec available in the host FFmpeg build. The test track is H.264. Both fragmented output and a normal seekable file with the movie metadata at the end were exercised. The frame size bound is the pixel count of 4,096 × 2,160. The decoder adjusts the resize axes for rotation metadata. Treat timestamps as estimates on the resampled timeline. There is no audio branch.

1. `SrvCtx::new` checks that the active CUDA runner owns a projector and that both `ffprobe` and `ffmpeg` list the `fd` input protocol. A version check alone misses builds without this protocol. The image path needs neither executable.
2. `parse_messages_mm` retains the order of media and text. `video::inline` decodes the data URL. The existing Decisions limits supply 16 MiB per decoded media file and 32 MiB per HTTP body. The HTTP body includes the base64 expansion. `http_body_util::Limited` applies the body bound while collecting the request.
3. `video::decode` writes to an anonymous temporary file and rewinds it before each child reads the descriptor. A pipe is simpler but cannot seek backward to decode a file whose track description follows the picture data. A fixed MOV demuxer and input protocol whitelist avoid opening a client-provided pathname or network URL. Only the selected video stream is mapped.
4. The source is scaled to a longest edge of at most 320 pixels before alignment. At this size the largest square yields 100 merged positions. The size preserves the distinctions in both the spatial and temporal controls and materially reduces attention work compared with a 768-square grid. Larger inputs to the still-image route retain the existing smart resize. The image reader also limits input dimensions and allocation before patch construction.
5. The CPU sampling budget reuses 32 MiB for returned RGB data. A pair of square frames occupies 614,400 bytes, so 54 pairs fit. The time limit per child is 30 seconds, a guard against a stalled local decoder. Even the longest complete request measured below finished within 8.3 seconds. This guard is independent of GPU inference time. A single codec thread limits CPU contention with other services on the Spark.

The scheduling code needs room for the user's question, markers, time labels and at least one decode position. A conservative bound for one label is its byte length at the clip duration, since the tokenizer can fall back to individual bytes. The decoder reserves a square grid for each pair even if the source is rectangular. This makes the calculation conservative for narrow frames. The engine checks the exact assembled token count a second time. For a mixed request the user must leave room for any later images and for the desired answer.

```text
text_cost = tokenize(rendered_question_with_delimiters).length
room = (remaining_context - text_cost - 1) / remaining_clips
per_pair = 100 + 2 + byte_length(formatted_duration_label)
pairs = min(floor(room / per_pair), floor(rgb_budget / (2 × stride)))
fps = min(2, 2 × pairs / duration)
frames = decode_at_rate(fps, upper_bound = 2 × pairs)
for i, (a,b) in enumerate(nonoverlapping_pairs(frames)):
    t = (2 × i + (0.5 if b exists else 0)) / fps
    emit time_label_rounded_to_tenths(t)
    emit vision_span(project(a, b or a))
tokenize_with_native_delimiters()
count_text_ids_and_projected_rows()
```

For the 55-second test, retaining two samples per second would require 110 frames. The buffer admits 108. Sampling at 108/55 frames per second spans the clip. Taking the first 108 frames would instead omit the final second. The measured prompt consists of 5,400 projected rows plus 517 text and delimiter tokens. It fits in an 8,192-token context with room for the requested 32 output tokens. A larger context alone cannot recover events between samples.

### Interfaces at the scheduler boundary

Read these interfaces in request order. Paths start at `crates/`.

- `serve/src/http.rs` provides `prepare_prompt`. It renders messages into text and ordered media using the active tokenizer and model dialect.
- `serve/src/lib.rs` provides `Engine::project_prompt`. It converts the rendered text and media into tokenized chunks and CPU-owned `VisionImage` vectors.
- `serve/src/http.rs` provides `enqueue_prepared`. It combines the prepared prompt and sampling options into a job and returns a token receiver. The job records the exact prompt count.
- `cuda/src/vision.rs` provides `layout`. It maps chunks, images, the PLE ID and capacity into physical IDs, four-word position records and packed features.
- In the same file, `with_visual` scopes the temporary device state to one inference operation.
- `Engine::eval_logits_mm` returns the last-row logits and the number of cached tokens, zero here.
- `Engine::chat_tokens_mm` returns the generated count. A false result from its callback stops emission.

The prompt estimator cannot know the final frame count before decode. Moving projection into a blocking task before enqueue makes malformed input visible before the first streaming event and gives the HTTP response the actual number of rows. The tradeoff is serialization under the engine mutex during media preparation. The configuration tested here serves one slot. The projected data stay on the host between preparation and prefill so the queue does not borrow an encoder's scratch allocation.

### Build and reproduce

Use a Linux host with the CUDA toolkit, a compatible driver, Cargo and a Rust toolchain. The test clients also require Python 3 and FFmpeg with the synthetic color source, PNG and H.264 encoding. The GPU builds used the repository lockfile. The `model/vision` feature makes image preprocessing available without linking Vulkan. CUDA enables the existing image codecs and the server's temporary-file dependency. The matrix kernels use the existing CUDA build and launch infrastructure.

Run the following in an experiment directory with the checkout named `slim` and a sibling `weights` directory. The download script reuses the ticketed GB10 checksum verifier and the RTX6-012 revision manifest. With `--weights` it includes both language shards. Omit that flag when the matching shards already exist. Keep the generated QSC between runs.

```bash
ticket=$(echo slim/ttmp/2026/12/15/RTX6-016--*)
python3 "$ticket/scripts/01-projector.py" --weights
export CUDA_SM=sm_120a   # use sm_121a on the Spark
export QWEN4_MMPROJ="$PWD/weights/q4gg/mmproj-F16.gguf"
(
  cd slim
  cargo build --locked --release --no-default-features \
    --features cuda -p lunatic-local --bin lunatic-local
  cargo test --locked --release --features cuda -p cuda \
    --test qwen4_vision -- --ignored --nocapture
  LUNATIC_REQUIRE_GPU=1 cargo test --locked --release \
    --features cuda -p cuda --lib --test qwen4_kernels \
    -- --test-threads=1
  cargo test --locked --release --no-default-features \
    --features cuda -p serve
)
bash "$ticket/scripts/02-server.sh" q4gg video
```

The server script records binary and projector hashes, runs the CLI discovery commands, checks the memory estimate and binds a loopback port. It polls `/v1/models` and terminates the server it started. The GGUF estimate was 31.09 GiB before adding the projector and transient buffers. On the Spark, check host available memory because the GPU shares it. The 20 GiB sidecar is a disk allocation and is distinct from the reported per-card footprint.

The workstation also used `bash "$ticket/scripts/02-server.sh" hf video` with the native checkpoint in `weights/q4`. The GGUF-oriented `info` command returned “No such device” on the directory. For that run I used the earlier measured native footprint and checked the 61,296 MiB free on the GPU before launch. The script's HF exception assumes this independent check. No native directory run was made on the Spark.


## Sending requests and verifying the result

The following client reads a local file and sends an inline data URL. It uses the advertised model ID. Supply a PNG or an MP4 as the first argument. Keep the server running manually for this example. The automated harness starts and stops its own instance.

```bash
bin=slim/target/release/lunatic-local
model=$(echo weights/q4gg/UD-IQ4_XS/*00001-of-00002.gguf)
"$bin" info "$model" --ctx 8192 --slots 1
"$bin" serve "$model" --mmproj "$QWEN4_MMPROJ" \
  --host 127.0.0.1 --port 18679 --slots 1 --tp 1 \
  --ctx 8192 --no-draft --reasoning-effort none
```

```python
import base64
import json
import sys
from pathlib import Path
from urllib.request import Request, urlopen

api = "http://127.0.0.1:18679/v1"
model = json.load(urlopen(api + "/models"))["data"][0]
path = Path(sys.argv[1])
movie = path.suffix.lower() == ".mp4"
assert model["video" if movie else "vision"]
kind = "video_url" if movie else "image_url"
mime = "video/mp4" if movie else "image/png"
payload = base64.b64encode(path.read_bytes()).decode()
media = {"type": kind, kind: {"url": f"data:{mime};base64,{payload}"}}
question = "What changes over time?" if movie else "Describe the image."
content = [media, {"type": "text", "text": question}]
body = {
    "model": model["id"], "max_tokens": 128,
    "reasoning_effort": "none", "temperature": 0,
    "messages": [{"role": "user", "content": content}],
}
request = Request(api + "/chat/completions", json.dumps(body).encode(),
                  {"Content-Type": "application/json"})
response = json.load(urlopen(request))
print(response["choices"][0]["message"]["content"])
print(response["usage"])
```

In Responses the media part belongs in the content of an input message. A valid shape before replacing the illustrative data is shown below. The `input_video` spelling is a local extension. The server converts it in `crates/serve/src/responses.rs`. A library restricted to a fixed schema may require a direct HTTP request.

```json
{
  "model": "Qwen4-35B-A3B",
  "input": [{
    "role": "user",
    "content": [
      {"type": "input_video", "video_url": "data:video/mp4;base64,<DATA>"},
      {"type": "input_text", "text": "What happens first and last?"}
    ]
  }],
  "reasoning": {"effort": "none"},
  "max_output_tokens": 32,
  "temperature": 0
}
```

### End-to-end evidence

The HTTP timer starts after the fixture has been created. It includes JSON construction, the loopback transport, decoder work, projection, language prefill, generation and response parsing. The measurements below come from one final run for each configuration. The Spark was shared. These are diagnostics for the supplied prompts and outputs, not throughput estimates.

| Control | Prompt tokens | RTX GGUF ms | RTX native ms | Spark GGUF ms |
|---|---:|---:|---:|---:|
| Red still | 128 | 49.4 | 59.2 | 249.9 |
| Blue still, same size | 128 | 48.7 | 56.4 | 239.0 |
| Red then blue images | 235 | 79.1 | 93.4 | 396.4 |
| Blue then red images | 235 | 79.6 | 91.2 | 434.2 |
| Left half red | 129 | 49.1 | 58.0 | 252.8 |
| Left half blue | 129 | 48.6 | 57.8 | 260.8 |
| MP4 red then blue, 2 s | 257 | 151.5 | 159.8 | 516.2 |
| MP4 blue then red, 2 s | 257 | 150.7 | 161.0 | 739.8 |
| MP4 odd final sample, 1.5 s | 257 | 151.7 | 160.4 | 478.5 |
| MP4 reduced sampling, 55 s | 5,917 | 1,600.3 | 1,644.9 | 8,293.7 |

Each control tests a different failure mode. A correct answer to a single color prompt could be guessed. Reversing the inputs leaves the text and the set of colors unchanged and makes the correct answer change. The two halves of a single image test the dependence on spatial arrangement within one grid. The repeated text prompt tests whether a visual request leaves state in the next sequence. All three configurations answered 27 both before and after the visual requests.

- **Decision logits.** Red and blue both won their respective two-choice questions. The six responses counted 200 input tokens each and zero cached tokens. The logits interface returns cache hits as the second tuple element. Returning the input length there would falsely claim a complete hit.
- **Streaming and sampling.** The one-token stream emitted red and a terminal event. A seeded request at temperature 0.6 also returned red. A generation cap tests early termination, but it does not exercise a network disconnect in the middle of a kernel.
- **API translation.** Anthropic Messages with a base64 blue image returned blue. Responses with a blue-to-red video returned “Blue, Red” and 257 input tokens.
- **Bad media.** A short invalid payload failed the MP4 signature check. A payload with the signature but no valid track failed the decoder. Neither produced a text answer.
- **Build checks.** Each target passed 17 CUDA library tests, 16 kernel tests, 39 server tests and the explicitly selected projector test. The macOS default server passed 36 tests. The Linux CUDA and Vulkan combination type-checked with the user-local LunarG shader compiler after the distribution compiler failed to build existing Vulkan shaders.

### Diagnosing a discrepancy

Start with `scripts/r/q4gg-final.log`, `scripts/r/hf-final.log` or `scripts/spark/q4gg-final.log` under RTX6-016. Compare the server capabilities, projector digest and prompt counts before comparing timings. Earlier files ending in `-image.log` and `-video.log` are historical measurements. Use `*-final.log` for the final behavior.

| Observation | First place to inspect |
|---|---|
| Vision is unavailable | `CudaGraph::with_projector`, model directory and projector shape |
| Images work and video is unavailable | `video::available` and the input section of each binary's `-protocols` |
| The count lacks 100 rows on a 320-square image | `project_prompt` and `enqueue_prepared` |
| Changing only the image produces stale text | `with_visual`, per-runner reset and graph selection |
| The two halves are interchanged | Patch packing, merged row coordinates and rotary pair selection |
| Video order is wrong | Sample rate, timestamp creation, frame pairing and the two patch matrices |
| A decision claims reused visual tokens | The second result of `eval_logits_mm` and `total_cached_tokens` |

The measurable result is that the supplied visual inputs change the generated answer in the expected direction on both GPU families. These small synthetic tests do not establish general video understanding, precise temporal localization, OCR quality or numerical parity with an independent Qwen4 implementation. The benchmark uses no surveillance recordings.

## Later

- Evaluate annotated real scenes and transient events before selecting an accuracy-oriented sampling policy.
- Measure contention before moving decoder work outside the serialized model section.
- Add visual prefix caching and speculative generation only with media-aware identity and position replay tests.
- Qualify additional projectors, multi-slot and tensor-parallel execution separately because their shapes and state ownership differ.
- Leave audio, remote fetching and live streams outside the local file interface because each needs its own input and resource model.

## Source trail

The code is on `rtx-pro-6000`. Start with `c53da74` for preprocessing and projection, `8561edc` for language integration, `4ed64dd` for media admission and `d86e45a` for grouped attention and the final controls. The scripts, raw receipts and investigation diary are stored in `ttmp/2026/12/15/RTX6-016--qwen4-cuda-vision-on-rtx-pro-6000-and-dgx-spark`. The previous chapter is [[PROJECT REPORT - Playback - Lunatic Local - Measuring and Tuning Agent Inference|Measuring and Tuning Agent Inference]]. The original workstation measurements are in [[PROJECT REPORT - Playback - Lunatic Local - From DGX Spark to Workstation Blackwell|From DGX Spark to Workstation Blackwell]].
