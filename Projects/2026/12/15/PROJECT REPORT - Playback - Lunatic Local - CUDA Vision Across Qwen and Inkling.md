---
title: "Lunatic Local — CUDA Vision Across Qwen and Inkling"
aliases:
  - Lunatic Local RTX study 5
tags: [project, project-report, playback, cuda, inference, blackwell, vision]
type: project-report
status: complete
created: 2026-12-15
repo: /Volumes/SSD/code/others/lunatic-local
source_ticket: RTX6-017
---

# How Qwen and Inkling convert images and video to decoder inputs

The first native Inkling run classified a uniform red square as black. A blue square produced the same answer. Both requests generated plausible one-word responses, used 103 prompt positions and reported zero cached positions. Changing the sampling temperature left the error intact. The first useful distinction came from comparing the order of individual coefficients in two copies of one matrix.

A single Inkling patch contains 20 × 20 × 3 = 1200 color values. The original linear projection expects three adjacent values from each pixel. The runtime reads all red values first, then green, then blue. The discrepancy can be corrected by permuting the columns of the matrix at load time. That correction restored both color directions. On a separate gradient image, every one of the 55,296 projected Inkling values then matched the result from the GGUF projector.

This experiment tests three aspects of multimodal inference independently. First, two ways of storing the same parameters should produce the same features. Second, a request that changes only the pixels should be able to change a generated answer or a decision. Third, the visual request should leave the next text request independent of those pixels. Each condition has its own experiment below.

The original hardware study is [[PROJECT REPORT - Playback - Lunatic Local - From DGX Spark to Workstation Blackwell|From DGX Spark to Workstation Blackwell]]. The code and raw measurements for this chapter are in the lunatic-local repository, ticket RTX6-017. The implementation commits are bb9990a, 84d3faf, 93a4fda and 26fe811.

## Experimental design

This study extends the CUDA implementation from [[PROJECT REPORT - Playback - Lunatic Local - Qwen4 CUDA Vision on RTX PRO 6000 and DGX Spark|Qwen4 CUDA Vision on RTX PRO 6000 and DGX Spark]] on the RTX PRO 6000 Blackwell Workstation Edition and DGX Spark GB10. The measured configuration uses one device, one slot, an 8192-position context and the ordinary decoder. A projector is the set of vision weights that converts pixels to input vectors of the width expected by the language model. In this repository the term includes the vision transformer and the final adapter.

| Step | Engineering question | Acceptance evidence |
|-----|-----------------------|----------------------------------|
| 1 | Does admission preserve input meaning? | Unsupported media produce an explanation before generation. |
| 2 | Can Swift use the existing Qwen4 path? | Reverse both image and clip order with its own BF16 projector. |
| 3 | Which dimensions vary across Qwen3? | Exercise small, dense and routed checkpoints through the same kernels. |
| 4 | Can we read original weights? | Compare all projected values on the same nonsquare gradient. |
| 5 | What does Inkling require? | Test class-token attention, image order, sampled clips and decisions. |

The supported input consists of text, ordered inline still images and self-contained MP4 clips with a video track of known duration. Use PNG or JPEG for the examples. Supply matching, trusted model artifacts. Only the visual track of a clip is consumed. The response is text or the result of an existing decision operation. The [Inkling model card](https://thinkingmachines.ai/model-card/inkling-2-mini/) lists text and image inputs. Video support here is an application of ordered images with timestamps. This distinction matters when the answer depends on motion between samples.

## 1. Convert HTTP input without losing content

Start at `crates/serve/src/http.rs`. The chat handler retains the raw JSON for templates, while the Responses handler also converts a list of typed input items into messages. Either transformation can discard information. Once a file part has disappeared, a text-only job can look valid and produce a plausible answer to a question the client never intended to ask alone.

`check_modalities` inspects the request before conversion. It checks requested output kinds and known audio, document and file inputs, including message audio and arrays inside tool results and function outputs. It does not traverse arbitrary user JSON or tool arguments as media. A field named `type` in a business record has no protocol meaning. This is why a recursive search over all JSON values would be wrong. Extending the template to insert an audio marker would still leave the decoder without a representation of the sound.

Use these entry points when testing a change.

- `GET /v1/models` exposes the active model ID and separate `vision` and `video` flags. The latter also requires working local codecs.
- `POST /v1/chat/completions` accepts `image_url` and `video_url` content parts. Keep the array order identical to the order in which the user refers to the items.
- `POST /v1/responses` accepts `input_image` and `input_video` message parts. Follow `convert_content` in `crates/serve/src/responses.rs` to see which fields reach chat processing.
- `POST /v1/messages` also supports Anthropic base64 image sources. Its `count_tokens` route cannot count projected images. Use the usage record from actual generation.
- `POST /v1/decisions` accepts `input_image` for the choice control. `/v1/systemone` retains its own image opt-in and size rules. Both use scoring rather than natural-language color extraction.

A minimal chat request has the following shape. Replace the placeholder with the base64 payload of a real clip. For a still, change the part type and field to `image_url` and use the appropriate image MIME type.

```json
{
  "model": "default",
  "temperature": 0,
  "reasoning_effort": "none",
  "messages": [{
    "role": "user",
    "content": [
      {"type": "video_url", "video_url": {
        "url": "data:video/mp4;base64,<payload>"
      }},
      {"type": "text", "text": "Which color appears first?"}
    ]
  }]
}
```

`parse_messages_mm` stores the bytes separately and emits a marker at each original position. A marker is an internal boundary between text chunks. It has no RGB information. `Engine::project_prompt` expands a clip into ordered spans before the final text chunks are tokenized. A request with N spans has N + 1 text chunks, allowing empty chunks between adjacent pictures.

```mermaid
flowchart TD
  A[Typed content] --> B[Admission and markers]
  B --> C[Image bytes]
  B --> D[MP4 video track]
  D --> E[Bounded RGB samples]
  E --> F[Qwen pairs or Inkling stills]
  C --> G[Vision encoder]
  F --> G
  B --> H[Template and text chunks]
  H --> I[Prompt layout]
  G --> I
  I --> J[Decoder prefill]
  J --> K[Logits or generation]
```

## 2. Connect a checkpoint to the right projector

A GGUF model typically stores the decoder in one or more files and places the visual transformer in a separate `mmproj` GGUF. A native Hugging Face directory can contain both systems under different tensor names in the same safetensors shards. The sidecar `.qsc` accelerates decoder loading. Keep it across runs. There is no new vision sidecar format.

`CudaGraph::with_projector` in `crates/serve/src/lib.rs` runs after construction of the language runner. It uses the runner's CUDA context. The normal selection order is an explicit `--mmproj` path, a recognized sibling projector, then visual tensors from a native model directory if no projector is active. `--no-mmproj` disables both sources. Put one model and its matching projector in each directory. A matching output width cannot establish that the two networks were trained together.

For a sharded Swift-Qwen4 GGUF, pass the first shard and supply the separately downloaded `mmproj-BF16.gguf` explicitly if it is outside the shard directory. The model family already provides the Qwen4 decoder, including its per-layer embedding lookup. The simpler approach of using the existing runner succeeded with the Swift projector, so the implementation adds no Swift-specific encoder. Keep Swift's own projection weights.

The CUDA graph exposes the `VisionRunner` interface for these runners.

| Text runner | Visual source | Insertion point |
|---|---|---|
| Qwen4 GGUF, including Swift | Matched GGUF or native directory | Hidden streams after text lookup |
| Qwen4 native | Embedded tensors or external projector | Native Qwen4 hidden streams |
| Qwen3.5, 3.6, 3.8 GGUF | Matched GGUF or native directory | FP32 hidden rows, before first norm |
| Inkling-2-Mini GGUF or native | Matched GGUF or native directory | BF16 partial residual after normalized lookup |

Supplying a directory to `--mmproj` selects a visual weight source independently of the decoder. For example, a quantized Qwen3.5-0.8B language model can read its original visual tensors without a conversion step. This option does not load the original Qwen3 language weights. The feature reuses the existing safetensors shard reader and requires the configuration and files referenced by the index.

```sh
bin=./target/release/lunatic-local
model=./weights/tiny/Qwen3.5-0.8B-Q4_K_M.gguf
"$bin" info "$model" --ctx 8192 --slots 1 --tp 1
"$bin" serve "$model" --mmproj ./weights/tinyhf \
  --host 127.0.0.1 --port 18679 \
  --ctx 8192 --slots 1 --tp 1 --no-draft
```

Inspect device memory before startup. The decoder estimate leaves out visual weights, temporary buffers and other processes. On the tested builds `info` could not inspect a native directory. For those runs I checked the actual weight sizes, available device memory and previous successful allocations. In particular, a report of total device memory is insufficient on a shared machine. The qualification scripts start one temporary loopback service at a time and stop that process after each run.

## 3. Derive the dimensions before reading a kernel

Use H for decoder width, E for vision width, F for the intermediate dimension of the vision feed-forward network, and D for the width of one attention head. A layer with A heads satisfies E = A × D. The number of layers determines how many sets of transformer weights are read. The **number of output rows** depends on the input grid. The **width of each row** depends on the language model.

| Visual network | Layers | A × D | E | F |
|---|---:|---:|---:|---:|
| Qwen3.5-0.8B | 12 | 12 × 64 | 768 | 3072 |
| Qwen3.5-2B and 4B | 24 | 16 × 64 | 1024 | 4096 |
| Larger tested Qwen models | 27 | 16 × 72 | 1152 | 4304 |
| Inkling-2-Mini | 23 | 16 × 64 | 1024 | 4096 |

Use [Qwen3.5-0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B/raw/main/config.json), [2B](https://huggingface.co/Qwen/Qwen3.5-2B/raw/main/config.json), [4B](https://huggingface.co/Qwen/Qwen3.5-4B/raw/main/config.json), [Qwen3.6-35B-A3B](https://huggingface.co/Qwen/Qwen3.6-35B-A3B/raw/main/config.json) and [Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B/raw/main/config.json) to compare `vision_config` with the corresponding headers. The measured configurations are listed separately below. A geometry match alone is a reason to run qualification.

For Qwen, each patch covers 16 × 16 pixels. A 320 × 320 still gives 20 × 20 patch positions. Grouping four neighbors into one language position yields 10 × 10 = 100 rows. The 4B projector writes 2560 floats per row. The 27B projector writes 5120. A hard-coded stride of 2048 can leave most of the output in the wrong row even though the encoder completed.

Inkling uses a 20 × 20 patch. The same still produces 16 × 16 patch positions plus one class row. All 257 rows participate in attention. Only 256 take part in the spatial merge, producing 8 × 8 = 64 rows of width 2304. The class row influences every output through attention without consuming a separate language position.

```text
320 x 320 RGB
   |
   +-- Qwen     20 x 20 -> 400 -> 100 x H
   |
   +-- Inkling  16 x 16 -> 257 -> 256 -> 64 x 2304
                         + CLS   - CLS
```

The shared `PatchProcessor` in `crates/model/src/vision_input.rs` already implements the two resize policies and position interpolation. Qwen rounds dimensions to multiples of 32 and packs patches in 2 × 2 group order. Inkling pads to a multiple of 40 and retains raster order until the merge. Sharing this processor avoids a second interpolation convention in the CUDA backend. A reshape alone would select the wrong four neighbors for Inkling.

## 4. Normalize weight layouts once

Read `crates/cuda/src/vision/weights.rs` next to `crates/cuda/src/safetensors.rs`. `VisionEncoder::open` gets metadata from a GGUF. `VisionEncoder::native` reads `vision_config` and asks `Safetensors::open_dir` to map the shards. The two sources supply the same logical matrices and vectors to `VisionEncoder::load`. CUDA uses FP16 matrix inputs and FP32 accumulation. Biases, normalization weights and LayerScale vectors are read as FP32. FP16 GGUF matrices that are already in the target order use a direct upload.

The simplest alternate deployment would require a second downloaded projector for every native model. This works when both artifacts are available and matched. It also makes a complete native checkpoint depend on a conversion. The shared loader moves the only format differences to startup. Every request subsequently uses the same CUDA operations.

### Qwen temporal convolution

The native Qwen patch weight has dimensions [E, 3, 2, 16, 16]. The dimension of size two is time. The input processor already supplies one contiguous planar RGB patch per frame. GGUF stores two matrices, `v.patch_embd.weight` and `v.patch_embd.weight.1`. An incorrect split at the midpoint of the original tensor assigns different output channels to the two frames. Instead `temporal_slices` splits each channel at its time dimension.

```text
for output in 0 .. E
    for channel in [R, G, B]
        append W[output, channel, 0, :, :] to W0
        append W[output, channel, 1, :, :] to W1

h = patch0 * transpose(W0) + bias + position
h = patch1 * transpose(W1) + h
```

A still supplies the same pixels to both slices. A video supplies neighboring samples. This formulation adds the bias once. Folding W0 and W1 into a single matrix works for repeated frames but loses the distinction between the first and second sample. `crates/cuda/tests/qwen4_vision.rs` checks repeated-frame equality and order sensitivity.

### Inkling patch order

Inkling's native `backbone.embeddings.patch_embedding.weight` has shape [1024, 1200]. Both flattened orders below contain exactly 1200 coefficients for one output channel. A byte-count check cannot distinguish them.

```text
native row     R0 G0 B0 R1 G1 B1 ... R399 G399 B399
processor row  R0 R1 ... R399 G0 ... G399 B0 ... B399
```

The first few red-channel values in the GGUF occurred at indices 0, 3, 6 and 9 in the native row. For each output channel `planar_patch_weights` therefore reads every third value, starting at offsets zero, one and two. The language runner, prompts and input pixels stay unchanged. In the first implementation both red and blue returned black, and both binary decisions selected red. After this one change both colors and both orders were correct. This failure identifies why successfully loading a projector is weak evidence of numerical correctness.

### Establish a numerical invariant

`crates/cuda/tests/vision_weights.rs` uses a 211 × 157 RGB gradient. Its width and height differ and neither is divisible by the patch group sizes. Its channels encode x, y and their bitwise exclusive OR. Swapping an axis, confusing channels or assuming a square grid becomes observable. The two loaders receive the same gradient, on the same GPU, through the same kernel binary. Compare before sampling or decoding.

| RTX model | Rows | Width | Maximum absolute difference |
|---|---:|---:|---:|
| Qwen3.5-0.8B | 35 | 1024 | 0 |
| Qwen4-35B-A3B | 35 | 2048 | 0 |
| Inkling-2-Mini | 24 | 2304 | 0 |

For these paired artifacts both formats produce the same effective matrix values. Therefore the test requires exact equality. A quantized projector, unrelated revision or independent kernel implementation would require a different numerical analysis. The equality test isolates loading. It cannot detect a shared inference error, which is why the end-to-end controls are separate.

## 5. Execute the visual transformer

`crates/cuda/src/vision.rs` owns the request buffers. `crates/cuda/cu/qwen4_vision.cu` implements the shared CUDA kernels. The original names reflect the first implementation. The runner passes a C-compatible `VisionArgs` with six device addresses and four scalar words. Its size is checked at compile time in both languages. A changed field order would make a correct allocation appear at the wrong argument offset.

A transformer block contains two residual updates. Let LN denote learned layer normalization, Q, K and V the query, key and value matrices, and S1 and S2 the Inkling vectors that scale each channel. For Qwen the scaling factors are one. The following pseudocode omits batch dimensions and names the tensors that cross operations.

```text
h = patch_projection(pixels) + position
if Inkling
    h[0] = class_embedding + class_position
    h = pre_layer_norm(h)

for layer in encoder
    q, k, v = split(linear(LN1(h)))
    q, k = spatial_rotation(q, k, coordinates)
    score = q * transpose(k) / sqrt(D)
    context = softmax_per_row(score) * v
    h = h + S1 * output_projection(context)
    h = h + S2 * down(GELU(up(LN2(h))))

if Inkling
    blocks = gather_neighbors(h[1:])
else
    blocks = reshape(post_layer_norm(h), [-1, 4*E])
features = project(GELU(merge(blocks)))
```

**Ordering in attention.** The vision transformer is bidirectional. Every query attends to every real patch in the same span. The language decoder will later use causal attention. Applying its causal mask here would prevent top-left patches from seeing bottom-right patches. Inkling's native query, key and value weights are three matrices. They are stacked along their output dimension once to use the same fused linear projection as Qwen.

**Positions.** Rotary position embedding, or RoPE, applies rotations to pairs of query and key components. Qwen uses pairs drawn from opposite halves of the head, with grid coordinates already in merger order. Inkling pairs adjacent components, places the class row at (0, 0) and offsets the horizontal and vertical coordinates by one. In both cases, use the same angle for the matching query and key component pairs. This rotation is independent of language-model position encoding.

**Memory and arithmetic.** A warp computes a 16 × 16 matrix tile using CUDA WMMA. Allocation of input rows rounds up to a tile boundary. Stores respect the real row count. An attention block computes one query and one head, retaining at most 2304 scores in shared memory, the 48 × 48 maximum Qwen patch grid. At FP32 this is 9216 bytes of score storage per block. Materializing all 16 heads of a full matrix would require 16 × 2304² × 4 bytes, or 324 MiB per layer. The per-query calculation avoids that allocation.

Eight lanes cooperate on a key. They read eight consecutive floats, a 32-byte sector. A 64-channel head needs eight such groups of components, and a 72-channel head needs nine. The kernel scales the dot product by the actual head width. The partial warp at the end of an odd Inkling grid executes the shuffle with all lanes present, reading the final real key for spare groups. Only real keys contribute entries to the sum. Repeating the last value for a maximum reduction does not change that maximum.

**Numerical conventions.** Accumulate matrix products and residuals in FP32. Subtract the largest score before exponentiation. Inkling applies the error-function GELU and learned per-channel residual scales. Qwen uses the tanh GELU approximation. The final 2 × 2 merge concatenates four E-wide rows to one 4E-wide row. The adapter maps it through 4E to H. Only these H-wide features enter the decoder. Running a distinct CUDA implementation per architecture would duplicate the same attention, normalization and matrix operations. The layer parameters, rotation and gather operations carry the differences.

## 6. Admit a clip without losing its timeline

`crates/serve/src/video.rs` uses FFprobe to obtain the first video track, geometry, orientation and duration. FFmpeg reads from a seekable temporary descriptor using its `fd` protocol. The request does not provide a filesystem path, network address or filter expression. The existing admission limits are 16 MiB per media file and 32 MiB for the entire HTTP body including base64. The decoder checks the inherited 4096 × 2160 pixel budget, the duration, the output byte bound and the process deadline. Keep those checks when changing sampling.

The server scales the longer side to at most 320 pixels, preserving aspect ratio. At that side length the two tested grids cost at most 100 Qwen rows per frame pair and 64 Inkling rows per still. It starts from the existing two-sample-per-second Qwen control. A pair then represents one second of video. For a long clip, a lower uniform rate retains both ends of the timeline. Stopping after the first context-sized sequence of samples would make questions about the end of the clip unreliable.

Let B be the available positions after reserving the rendered text and a decode position. Let L be the length in bytes of the longest rendered timestamp. One BPE token per byte bounds the text cost of that label. The code also reserves the special tokens for each span. The exact expanded token count is checked after rendering.

```text
Qwen pair cost    = 100 + 2 + L
Inkling pair cost = 2 * (64 + 6 + L)
RGB stride        = width * height * 3
pairs = min(floor(B / cost),
            floor(byte_budget / (2 * stride)))
rate  = min(2, 2 * pairs / duration)
```

For a square 320px clip, one RGB frame occupies 307200 bytes. Two frames occupy 614400 bytes, so the 32 MiB decoded buffer can hold at most 54 such pairs. The token budget may be smaller. These bounds describe request cost. Short events can occur between retained frames.

Consider four samples captured at 0, 0.5, 1 and 1.5 seconds. The Qwen adapter consumes the first two together and the last two together. Each pair receives a midpoint label. If a last sample is unpaired, its pixels are repeated in the second slice. Inkling has one flattened RGB projection per patch. It receives four separately encoded, timestamped images. Treating every clip as independent stills would discard the Qwen temporal computation. Combining pairs on Inkling would require weights the image encoder does not supply.

```text
sample order      A    A    B    B
Qwen spans       [ A + A ] [ B + B ]   200 visual rows
Inkling spans    [A]  [A]  [B]  [B]    256 visual rows
```

The row counts above exclude timestamp text, model delimiters, the question and assistant header. They explain why counting image markers in the original JSON cannot predict final prompt usage.

## 7. Insert visual rows in the decoder

`Engine::split_prompt_with_images` tokenizes the text around each span. It places Qwen vision delimiters or Inkling content delimiters around it. `VisualPrompt::upload` then constructs parallel arrays. One is a flat token sequence for the decoder. A second stores four unsigned words for every position. A third concatenates the H-wide visual feature rows.

| Coordinate entry | Interpretation |
|---|---|
| (p, p, p, 0) | Normal text at rotary position p |
| (p, p + y, p + x, i + 1) | Visual feature i at grid coordinate (x, y) |

The fourth word is one-based so zero can mean ordinary text. Physical positions in the key and value cache advance once per text token and once per projected row. For Qwen, three-axis rotary coordinates advance differently. After a 10 × 10 image the next text coordinate advances by 10, while the physical cache gained 100 entries. Conflating those quantities changes the positions of all subsequent words. Inkling uses ordinary one-dimensional language positions and consumes the fourth word for feature selection.

```text
for each prefill chunk starting at global position s
    lookup token embeddings into local scratch
    for local row j
        selector = positions[s + j].feature
        if selector != 0
            scratch[j] = features[selector - 1]
    execute decoder layers using the correct position rule
```

- In `crates/cuda/src/qwen35.rs`, find `launch_trunk_body`. `fl_embed_lookup` fills FP32 `d_h`. Replace visual rows before the first layer normalization. Placeholder ID zero is safe only because the visual vector overwrites it before the layer uses it.
- In `crates/cuda/src/runner.rs`, find `InklingCuda::prefill_with_stats`. Its lookup kernel, `ink2_embed_lookup`, already normalizes ordinary embeddings. Inject into BF16 `d_partial` after that operation. Applying the token embedding normalization to the projected image would change the learned scale.
- In `crates/cuda/src/qwen4.rs` and `qwen4_runner.rs`, follow the GGUF and native paths through their `VisionRunner` implementations. Qwen4 can have multiple hidden streams. The injection kernel copies the same feature into each stream. Its placeholder ID also has meaning to the per-layer embedding path.

The unit of isolation is the visual request. `with_visual` installs the prompt, calls the existing scoring or generation operation and clears the sequence. The visual cases avoid token-only prefix reuse and speculation. Captured text graphs cannot supply a request-specific feature pointer or rotary grid. Reusing their arguments without updating those addresses would couple the next request to an earlier allocation.

A feature-aware cache would require stable identities for the media, preprocessing, frame selection, model weights, positions and prompt. A fresh prefill is simpler for these single-slot runs. Two independent observations test this choice. Red and blue answers follow the current pixels in both orders. A text-only control before and after the media requests returns 27. In addition, the harness checks that the usage record reports zero cached visual prompt tokens.

## 8. Experimental method

All paths in this section are relative to the experiment parent unless specified. It contains the checkout at `slim/` and the model directories at `weights/`. The experiment scripts are in the RTX6-017 ticket. The earlier GB10-011 and RTX6-012 tickets provide the manifest and digest routines. The checks use the repository's CUDA feature, the installed NVIDIA driver, Python 3, curl and FFmpeg with H.264 encoding for synthetic fixtures. The server uses FFmpeg only for decoding.

### Build and run the control

Select `sm_120a` on the workstation or `sm_121a` on GB10. Check the CUDA toolkit and the binary's architecture before interpreting performance. The standalone release build below excludes Vulkan.

```sh
cd slim
export CUDA_SM=sm_120a
cargo build --release --locked -p lunatic-local \
  --no-default-features --features cuda \
  --bin lunatic-local
cd ..
ticket=$(echo slim/ttmp/2026/12/15/RTX6-017--*)
scripts=$ticket/scripts
```

The fetch routine checks the existing `slim/.probe-root` experiment marker before writing data files. For a new isolated test checkout, create that empty marker after checking that the parent is the intended experiment directory and has space for the selected weights and sidecars. Choose only the keys you need. The following example pairs a single small GGUF decoder with two sources of visual weights.

```sh
python3 "$scripts/01-more-weights.py" tiny tinyhf
bash "$scripts/02-test.sh" tiny
bash "$scripts/02-test.sh" tinyhf
```

The shell harness queries the version, help and memory estimate, checks port availability, polls `/v1/models` and stops its server with a termination signal on exit. `03-test.py` generates its media with FFmpeg. Keep concurrent runs on different hosts. The harness uses one local port and the timing includes other work competing for GPU time.

### Separate the questions a test can answer

1. **Loader parity.** Run the same gradient through both sources and compare projected floats. An error here precedes the language model.
2. **Spatial sensitivity.** Switch the left color of a two-color still. A model that only detects the presence of both colors can fail this test.
3. **Sequence order.** Send two ordered images, then reverse them. Repeat with a two-second MP4 containing the same two colors. The client searches the answer for the expected words in order.
4. **Scoring.** Ask the decisions endpoint to choose red or blue given a still. This exercises logits through a different caller from chat sampling.
5. **State.** Force a chunk boundary inside an image and repeat the text and media controls. Disable the projector entirely and check that text still works. Try an audio or file part and verify it is refused.

The `chunk` mode selects 64 positions because that is the row count of a 320px Inkling still. With preceding text, the first boundary falls inside the image. It also falls inside a 100-row Qwen still. `disabled` passes `--no-mmproj`. `protocol` checks Messages, Responses, streaming chat and admission on the count route.

```sh
for mode in chunk disabled protocol
do
  bash "$scripts/02-test.sh" ink "$mode"
  bash "$scripts/02-test.sh" dense "$mode"
done
```

Run the GPU tests from inside `slim`. The explicit ignored tests need real weights. The default test invocation alone will skip them.

```sh
cd slim
cargo test --release --locked -p serve \
  --no-default-features --features cuda
LUNATIC_REQUIRE_GPU=1 cargo test --release --locked \
  --features cuda -p cuda --lib --test qwen4_kernels \
  -- --test-threads=1

export QWEN4_MMPROJ=../weights/q4gg/mmproj-F16.gguf
cargo test --release --locked --features cuda \
  -p cuda --test qwen4_vision -- --ignored --nocapture

export VISION_NATIVE=../weights/tinyhf
export VISION_GGUF=../weights/tiny/mmproj-F16.gguf
export VISION_WIDTH=1024
cargo test --release --locked --features cuda \
  -p cuda --test vision_weights -- --ignored --nocapture
```

For Inkling use `ink`, `inkgg` and width 2304. For Qwen4 use `q4`, `q4gg` and width 2048. The dedicated comparison loads only visual parameters into the GPU. The HTTP harness does require its decoder.

## 9. Hardware measurements

Inside RTX6-017, the directories `scripts/r` and `scripts/spark` contain one `17-<key>-release.log` per final HTTP configuration. Each includes a binary SHA-256, memory snapshot, model ID, individual answers, timing and token usage. The final binaries have digest prefixes `9ebc6bcc` on the workstation and `344df811` on Spark. Logs without the release suffix include the earlier bring-up experiments. The first failed Inkling run is retained separately.

The tables report milliseconds from the Python client on the GPU host. Each cell is the closed interval between the two observations for the color reversals. Stills are greedy single-image requests. Clips are two seconds long, with one second of each color in opposite orders. Timings include request handling, decoding media, projection, prefill and generated text. Startup and model download are excluded. These measurements demonstrate operational cost under the observed workload. They do not estimate a latency percentile or isolate encoder throughput.

### RTX PRO 6000

| Key | Checkpoint | Still ms | Clip ms |
|------|-----------------------|-----------|-----------|
| tiny | 3.5-0.8B GGUF | 18.3–19.0 | 95.7–97.5 |
| tinyhf | Same text, native vision | 17.5–19.1 | 95.5–97.4 |
| dense | 3.5-4B | 43.1–45.0 | 134.6–136.6 |
| q35m | 3.5-35B-A3B | 55.8–57.5 | 156.2–161.9 |
| q36d | 3.6-27B | 130.7–132.0 | 264.3–270.1 |
| moe | 3.6-35B-A3B | 55.5–56.7 | 154.4–156.0 |
| q38 | 3.8-27B | 109.1–109.4 | 237.5–243.7 |
| q4gg | Qwen4 GGUF | 49.0–50.4 | 156.4–159.0 |
| swift | Swift-Qwen4 | 48.8–49.8 | 156.0–157.0 |
| q4 | Qwen4 native | 63.2–135.2 | 181.9–274.1 |
| inkgg | Inkling GGUF | 45.4–46.4 | 158.2–159.5 |
| ink | Inkling native | 44.3–44.9 | 162.7–163.1 |

The `tiny` and `tinyhf` rows hold the language weights fixed. The ranges overlap for both workloads. Direct native loading removes a packaging requirement. These observations give no reason to claim a request-time speedup. The larger difference between `q4gg` and `q4` includes a change of decoder and quantization. The first native Qwen4 still took more than twice as long as the second. A causal explanation would require repeated, interleaved runs with the same decoder.

### DGX Spark

| Key | Checkpoint | Still ms | Clip ms |
|------|-----------------------|-----------|-----------|
| dense | 3.5-4B | 122.0 | 306.4–350.7 |
| moe | 3.6-35B-A3B | 223.3–223.8 | 428.6–447.2 |
| q38 | 3.8-27B | 338.3–359.5 | 859.1–864.9 |
| q4gg | Qwen4 GGUF | 195.0–204.2 | 428.2–434.1 |
| swift | Swift-Qwen4 | 194.2–201.0 | 419.5–463.2 |
| ink | Inkling native | 240.3–242.3 | 516.8–530.0 |

All twelve RTX configurations and all six Spark configurations passed the ordered media and decision controls. Run `python3 scripts/04-check-report.py` from the ticket to verify the table values and per-host binaries against the saved logs.

The Spark runs use the GB10 build and the same fixture generator. Both hosts ran existing workloads during the study. The machine comparison describes these particular requests and machines. Compare the observed output lengths before attributing differences to the GPU.

### A second image task

The `chart` mode reads `gb10-inkling-groups.png` from the GB10-001 ticket. This is a 1728 × 832 benchmark plot. The questions ask for its large title and for the numeric annotations on the first two bars. Neither question supplies the title or numeric values. Native Inkling, Qwen3.5-4B and Qwen4 GGUF on RTX each read “64 routes at three levels of expert reuse” and returned 334.72 and 648.67 in the correct order. This checks text recognition and row selection on one real plot. It does not establish general OCR accuracy.

### Failure localization

| Observation | First inspection |
|--------------------------|------------------------------------|
| No vision flag | Inspect the selected runner, projector path, native tensor names and output width. |
| Still works, clip refused | Verify the two local FFmpeg tools and their input protocols. |
| Red and blue both give black | Compare the native patch row with the GGUF row and check the planar conversion. |
| Reversed clips give the same answer | Inspect sample order, timestamp placement and which temporal matrix reads each frame. |
| A second image changes the wrong rows | Check the one-based feature selector and the global chunk offset. |
| Text changes after an image | Check sequence cleanup, prefix state and captured graph arguments. |

## Limits and further experiments

- Audio understanding and transcription need a trained audio encoder or an independent speech model.
- PDF and document ingestion need a renderer, page selection and resource accounting.
- Live video requires stream decoding and a policy for retaining temporal context.
- Multi-slot and multi-device visual serving require request-local buffers and scheduling tests.
- Direct native Qwen3 language loading is a separate decoder project. This work reads its visual weights with a GGUF decoder.
- Broader quality claims need labeled data for OCR, temporal reasoning and natural scenes.
