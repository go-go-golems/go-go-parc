---
title: "Constraining Qwen4 generation with request-scoped programs"
aliases: ["Programmable inference DC-015"]
tags: [project, project-report, inference, compiler-toolkit, cuda]
type: project-report
status: complete
created: 2026-12-20
repo: /home/manuel/code/others/llms/lunatic-local
branch: research/decoding-compiler
revision: "d5e4754"
source_ticket: DC-015
---

# Constraining Qwen4 generation with request-scoped programs

The Qwen4 server needed 25 tokens to produce a call to `lookup` with the Boolean argument `urgent=true`. On the DGX Spark the speculative verifier reported one more output position than the server sent. Which token should end the call, and which component has enough information to decide?

In ordinary decoding, the model selects one token at a time. In speculative decoding, a draft model proposes several tokens and the target model evaluates those proposals together. This verification step can return a block of tokens even when the application needs only its first few entries. A correct implementation needs a rule for the next token at each possible prefix and a separate rule for when a prefix becomes part of the response.

> [!summary]
> DC-015 binds an authorized set of answers and an optional sampling program to one request. A compiler builds a graph of token transitions that can spell those answers. At each step the sampler can select only tokens that still allow completion within the remaining budget. Five paired requests on the Spark delivered the same 52 token IDs in ordinary and speculative decoding, including the complete 25-token tool call.

## The application specifies the permitted answers

Consider a service that checks a build and returns either `{"ok":true}` or `{"ok":false}`. Asking for JSON in a prompt leaves the whole vocabulary available to the model. Parsing the response afterward can detect a malformed answer, but a streaming client may already have received its first few bytes. To constrain generation itself, the service needs to decide whether each possible next token can still lead to a valid answer.

The implementation represents this particular language by listing both strings. A *profile* is an operator-owned description of permitted answers and an optional sampling program. For text the operator lists literal strings. For tools the operator lists permitted function names and argument tuples alongside the tool declarations. This excerpt from the test catalog defines the two possible JSON responses.

```json
{
  "json": {
    "outputs": ["{\"ok\":true}", "{\"ok\":false}"]
  }
}
```

Each output must be nonempty. The set must also be *prefix-free*, meaning that no complete answer can be the beginning of a longer one. A set containing `A` and `AB` would require another decision after `A`. Rejecting such sets lets the server terminate immediately upon reaching a complete answer. This matters when the last permitted output token also uses the last available position.

The finite representation works for a small set of status reports, labels or approved function calls. It requires enumerating the permitted values. A schema allowing an arbitrary address or a recursively nested object would need a different parser. Even within the two-answer example, the model can still choose the wrong Boolean value. The constraint establishes membership in a set of outputs. Determining whether the build passed requires independent evidence.

## A profile belongs to one admitted request

The supported server uses a single GPU, a single Qwen4 Hugging Face CUDA slot and a loopback HTTP listener. The operator enables profiles with `--decoding-profiles FILE`. A client requests a name through `POST /v1/chat/completions`, supplies a bearer credential and disables reasoning. Here is the request body for the JSON example.

```json
{
  "model": "q4",
  "messages": [
    {"role": "user", "content": "Report whether the check passed."}
  ],
  "decoding_profile": "json",
  "reasoning_effort": "none",
  "temperature": 0,
  "seed": 42,
  "max_tokens": 128
}
```

`Profiles::resolve` in `crates/serve/src/profiles.rs` looks up the SHA-256 digest of the credential in the catalog's access list. The selected profile must be listed for this caller. Any tool declarations in the request must equal the registered declarations. Both the program and its location come from the operator. Unprofiled requests retain the normal server behavior.

A file replacement creates a timing problem. A request can pass authorization, wait in the worker queue, then begin generation after the operator has changed the meaning of `json`. Repeating the lookup at execution time could run a different program. The server instead retains a shared reference to the compiled profile at admission. It reports the local catalog revision through `x-decoding-profile-revision`. Subsequent admissions detect changed file bytes and compile a new revision. Reproducing an experiment across server restarts requires saving the actual catalog.

The existing 64 KiB program artifact limit bounds the file. Compilation has a separate work allowance because even a short string has many substrings. The compiler charges one unit per substring byte examined and per matching token ID. A further limit counts profiles held across catalog replacements, including older revisions still referenced by queued jobs.

Every queued request gets its own *cursor*, a record of the committed prefix and remaining budget. Each target row computes next-token scores for one possible prefix. A *mask* marks the token IDs the sampler may choose for that row.

```mermaid
flowchart TD
    C["Operator catalog and model tokenizer"] --> P["Compiled token transitions and distances"]
    H["Chat request, credential and tools"] --> A["Authorize and calculate output budget"]
    P --> A
    A --> Q["Queue a fixed revision and a fresh cursor"]
    Q --> M["Project legal tokens for each target row"]
    M --> G["Apply masks and sample on CUDA"]
    G --> R["Resolve proposals into a block"]
    R --> V["Send next token"]
    V -->|Successful send| D["Advance committed cursor"]
    D -->|More in block| V
    D -->|Need new block| M
    D -->|Terminal and worker successful| F["Finish text or release the tool call"]
    V -->|Send refused| X["Cancel without committing that token"]
```

The handler in `crates/serve/src/http.rs` accepts text inputs with reasoning off, without stop strings or predicted output. A stop string could otherwise terminate a response at an incomplete prefix. The effective output budget is the smaller of the requested limit and the available context after reserving the prompt and one further position. `Profile::queue` rejects a request if even its shortest permitted completion exceeds that budget.

## Compile byte prefixes into token transitions

A tokenizer can represent one string in several ways. Suppose a tokenizer has a token for `true}` and separate tokens for `tr` and `ue}`. Encoding an answer once and forcing that sequence would exclude the second spelling. It would also change the model's choices wherever several tokens can extend the same prefix.

`Profile::compile` in `crates/inference-programs/src/application.rs` builds a tree of byte prefixes. Each node denotes the bytes generated so far. Shared prefixes such as `{"ok":` occupy the same nodes for both answers. `Vocabulary::new` indexes the raw bytes of ordinary tokens. The server excludes control IDs, end-of-sequence IDs and additional stop IDs. Empty byte strings cannot advance the parser and are omitted.

For each answer the compiler looks up every substring up to the length of the longest ordinary token. Every matching ID becomes an edge between two nodes, possibly skipping several bytes. Working with bytes also permits a token boundary in the middle of a UTF-8 character. The parser only requires the entire answer to have the registered spelling.

All edges advance through the answer, so there are no cycles. Compute the minimum number of additional tokens needed to finish by visiting nodes in reverse allocation order. Denote this distance by $d(s)$ for a node $s$. Terminal nodes have distance zero. At every other node use the minimum of $1+d(t)$ over its outgoing edges to nodes $t$. A node without a route to a terminal has infinite distance.

With $r$ tokens remaining, the edge labeled $i$ from $s$ to $t$ is eligible precisely when

$$
1 + d(t) \le r.
$$

The proposed token occupies one position. The second term reserves enough positions to complete the answer. The implementation tests $d(t) < r$ so that it never needs to add one to the integer used for infinity.

### Work through a small vocabulary

The Rust tests use six artificial tokens. Each eligible ID $i$ contributes $2^i$ to the mask. These IDs are small enough to inspect the entire mask as an integer.

| ID | Token bytes shown as text | Bit value |
|---:|---|---:|
| 0 | `{"ok":` | 1 |
| 1 | `tr` | 2 |
| 2 | `ue}` | 4 |
| 3 | `false}` | 8 |
| 4 | `X` | 16 |
| 5 | `true}` | 32 |

At the root only ID 0 can begin either answer. After it, two positions remain if the request started with a budget of three. IDs 1, 3 and 5 are legal. The mask is $2+8+32=42$. If the model picks ID 1, only ID 2 can follow, giving mask 4.

Now start with two positions. After ID 0 there is just one left. ID 1 still spells the beginning of a valid answer, but it would leave no position for ID 2. The mask becomes $8+32=40$. Both Boolean outcomes remain available through the single-token endings. With one position at admission the server rejects the entire request, since the minimum distance from the root is two.

## Speculative rows require temporary parser states

DFlash2 proposes a sequence of tokens. The target model evaluates several rows together. Row zero predicts the next token from the committed prefix. Each later row is useful only if the preceding proposals were accepted. Applying mask 1 to every row of the previous example would force the opening fragment repeatedly. Updating the committed parser while walking proposals would make it depend on tokens the verifier might later reject.

`Cursor::project` uses a temporary node for the whole block. The first input ID supplies model context. It never advances the temporary cursor. On the initial draw this ID is the last prompt token and the parser begins at the root. On later draws the first ID is a token already committed.

```text
trial = committed_node
live_rows = 0
clear all masks
for i in prospective_rows starting at zero:
    if i == remaining_budget:
        break
    if i > 0:
        trial = legal_step(trial, previous[i], remaining_budget - i + 1)
        if no such step exists:
            break
    if trial is terminal:
        break
    masks[i] = eligible_ids(trial, remaining_budget - i)
    live_rows += 1
```

The test input `[99, 0, 1, 4]` with a three-token budget yields `[1, 42, 4, 0]`. The 99 stands for previously processed input. After proposals 0 and 1, row two requires ID 2. The last row is unused because the budget is exhausted. If the proposal directly after 0 is the invalid ID 4 instead, the target can still choose a valid correction at the preceding row. No later row based on that invalid prefix can contribute.

The test `trial_masks_match_serial_delivery_for_every_draft_pair` enumerates all 36 proposal pairs at both budgets. For each reachable row it compares the projected mask with the mask after serial delivery of that prefix. It also checks that unused rows remain clear. This checks the parser independently of how accurately the draft model predicts tokens.

## The constraint takes effect before ranking

In `crates/cuda/src/qwen4_runner.rs`, `prepare_sample_rows` writes the plans, live row count, error indicators and mask words into memory with stable addresses. A captured CUDA graph can reuse the same addresses when the allowed tokens change. Each row uses one 32-bit word per 32 vocabulary entries, rounded up. The first draw after prompt processing, ordinary decoding and speculative verification all use this machinery.

`q4_program_sample` in `crates/cuda/cu/inkling2_mtp.cu` applies sparse score adjustments, excludes forbidden IDs and nonfinite scores, then performs ranking and sampling. The order matters. If the largest unconstrained score belongs to a forbidden token, selecting a top candidate first and removing it afterward could discard the only choice examined. The sampler excludes forbidden scores even when a cutoff is itself negative infinity. The host checks row errors after synchronization. An unused speculative row supplies no token to the response.

A profile can additionally supply one verified `before_sample` program. It cannot add its own mask or compete with an active global sampling selector. The `sampled` fixture uses `tools/decoding-compiler/programs/square.ts`, which sets temperature to 0.8, keeps up to 16 candidates and squares the retained probability weights. For example, weights of 0.75 and 0.25 become 0.90 and 0.10 after squaring and renormalization. The draw is keyed by seed and logical output position, so computing extra rows does not consume the next committed position's draw.

These operations define a distribution at the current prefix. Conditioning the original model on eventual completion would also require the probability of every allowed continuation after each possible token. The distance calculation establishes feasibility alone. A successful constrained response therefore says little about the probability the unconstrained model would have assigned to that result.

## Completion has both parser and delivery conditions

`Session::deliver` validates the chosen ID, calls the worker's output function, and advances the cursor only if the function succeeds. In `drain_generation_queue` in `crates/serve/src/lib.rs` that success means the worker sent the ID into a channel. The HTTP connection can still close before the client receives it. `Request::finish` records a completed profile only when the parser reached a terminal and the worker finished without cancellation or failure.

For a tool call, `Catalog::compile` checks the declared function, required arguments, top-level types and enumerated values. It renders the arguments using the existing Qwen4 format and parses them back. This detects a string such as `"true"` that could be read back as Boolean `true`. It also checks the tokenized call with `parse_qwen4_generated_ids` in `crates/serve/src/qwen4_chat.rs`. The opening and closing controls are specific token IDs. Ordinary bytes spelling the same visible markup cannot replace them.

Streaming text can expose a partial answer. For a profiled tool call, `sse_openai` holds the tool delta until successful completion. The server then sends one complete call. Executing that function remains a separate application decision.

## What the Spark actually delivered

The driver used the same prompt and seed 42 for five pairs. It forced the plain proposer for buffered responses, detached it for streamed responses and collected `delivery_id`, `round_end` and `request_end` events. It checked contiguous delivery indices, zero event loss, final counts, response contents and exact token ID equality.

| Profile | Decoded result in both runs | IDs per run | DFlash verification rounds | Excess verifier positions |
|---|---|---:|---:|---:|
| JSON | `{"ok":true}` | 6 | 4 | 0 |
| UTF-8 | `café — 東京` | 14 | 12 | 0 |
| Sampler override | `{"ok":true}` | 6 | 4 | 0 |
| One position | `A` | 1 | 0 | 0 |
| Tool | `lookup(urgent=true)` | 25 | 8 | 1 |

All 28 verification rounds used graphs. The one-position response finished with `stop` on the first draw. The tool sequence began with ID 248058 and ended with 248059. Both modes reported `tool_calls`. After the first draw, the eight rounds reported 25 produced positions but only 24 callbacks. Delivery ended on the closing control, so the difference of one measures unused work. The counters give no evidence of a valid extra application token.

The driver also closed a longer text stream after the first content delta. The worker recorded one successful send followed by cancellation. The next request completed all 25 tool IDs. Eight negative cases exercised missing or incorrect credentials, an unknown profile, a mismatched tool declaration, insufficient budget, a stop string, enabled reasoning and a competing global sampling selector. A final unprofiled call returned without a revision header.

These pairs exercised two changes together, decoding strategy and HTTP response mode. They establish agreement for those specific combinations. A distributional comparison would require repeated draws across seeds. A throughput study would need fixed transport settings and separate timing measurements.

## Reproduce and review

At `d5e4754` in `lunatic-local`, start with the parser, host sampler and server tests. The recorded local build used Rust 1.90.

```sh
cargo +1.90.0 test --locked --offline -p inference-programs application:: --lib
cargo +1.90.0 test --locked --offline -p model --lib program_sample::
cargo +1.90.0 test --locked --offline -p serve --lib --test pure
```

The ticket directory is `ttmp/2026/12/19/DC-015--request-scoped-application-decoding-programs`. Its `index.md` gives the server invocation. Compile `scripts/probe.ts` and the `plain.ts` and `square.ts` examples with `node tools/decoding-compiler/programs.mjs FILE`. Save their outputs as `dc-probe15.json`, `dc-plain.json` and `dc-square.json` beside `scripts/live15.py` and the CUDA executable in an isolated directory. The test credential is public and belongs only on that dedicated loopback server.

Run `python3 live15.py prepare`, start the server with the generated catalog and an empty operator registry, then wait for the model listing before running `python3 live15.py run`. Compare the ID sequences and cancellation outcomes with `scripts/spark.txt`. The operator contract is in `tools/decoding-compiler/PROGRAMS.md`. The ticket's `reference/01-diary.md` records the progression from byte-level tests to the live worker and HTTP checks.

## Related reports

[[PROJECT REPORT - DC-007 - Defining the sampling distribution for speculative verification|The sampling study]] defines the target transform that follows masking. [[PROJECT REPORT - DC-009 - Sharing request state across inference hooks|The program lifetime study]] explains why queued requests retain their revision. [[PROJECT REPORT - DC-013 - Testing the probability law and continuation state of a decoding round|The handoff experiment]] separates agreement on a visible prefix from agreement on its continuation.
