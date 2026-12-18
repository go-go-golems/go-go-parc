---
title: "Following a JavaScript promise through a Genode Report session"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-021]
---

# Following a JavaScript promise through a Genode Report session

Two JavaScript clients sent a string containing 4,096 repetitions of 界. Alpha submitted 12,318 bytes. Beta submitted 12,317 bytes. Both received their own value, then completed a second operation. The difference of one byte came from the length of the client name in the encoded object.

A useful question about this result is where the bytes waited while the other client ran. To answer it we need to examine three objects with different lifetimes. A JavaScript Promise represents an operation in one isolate. A Genode session carries authority to communicate with one provider. A dataspace supplies the storage that the two components can map. The experiment in GENODE-021 connects these three objects using the existing Report protocol.

## From a published value to a directed response

In the first Notes implementation a writer submitted a JSON document through Report. A component called report_rom made the latest value readable through a ROM session. This is a useful representation of current state. A newly started view can read that state without asking its producer to repeat all the operations that created it.

A database call poses a different problem. Suppose one editor asks for document 17 and another asks for 32. A reader that only observes the most recently published document cannot infer which caller requested it. We could add a registry of client identifiers and create distinct ROM labels. The Report interface already has a return path scoped to the originating session. We used that path for this experiment.

```mermaid
flowchart LR
    A["Alpha isolate"] --> CA["Client A"]
    B["Beta isolate"] --> CB["Client B"]
    CA --> SA["Session A and mapping A"]
    CB --> SB["Session B and mapping B"]
    SA --> R["Records entrypoint"]
    SB --> R
    R -->|finish token| SA
    R -->|finish token| SB
    SA -->|signal| CA
    SB -->|signal| CB
```

The connections are created by the deployment. The two clients have separate address spaces and distinct sessions at the same provider. The string inside the JSON request has no effect on routing. The test includes a role in the message so that it can detect delivery to the wrong destination.

## Reading the native interface

Open the upstream header `repos/os/include/report_session/report_session.h` in a reconstructed checkout. It declares four operations. Their ordering is the contract that matters here.

| Method | Responsibility in this experiment |
|---|---|
| `dataspace()` | Return a capability for the buffer allocated for this session. |
| `response_sigh(cap)` | Register the destination of a completion notification. |
| `submit(n)` | Transfer the first n bytes of the buffer to the provider. |
| `obtain_response()` | Put the completed reply into the shared region and return its length. |

The header says “While this method is called, the information in the dataspace must not be modified by the client.” That time interval is important. When the submit RPC finishes, the client can use its mapping again. Work deferred to a later execution turn must have its own copy. The provider consequently copies the request while servicing the RPC. The deferred handler receives that copy, and the caller receives a new copy on completion.

The session requests 65,536 bytes. This is sixteen times the 4,096-byte envelope used in the first Notes prototype. The experiment intentionally exceeds that earlier limit. Sizing the mapping this way provides a simple test of the transport independently of the document model. The two live sessions account for 128 KiB of mapped payload buffers at the server. This calculation excludes the private strings, code, session metadata and V8 allocations. Mapping a buffer into two address spaces does not create two independent physical copies.

## Following one call through the host

The V8 receiver is a packaged script evaluated by the existing standalone host. The host adds a function whose data field contains a reference to its native Agent. The script can ask the host to submit through the already established client connection. It cannot specify a filesystem path or an arbitrary service provider. The native side checks the operation, argument types and UTF-8 length before copying.

The runtime keeps one unresolved Promise per outbound connection. The simplified algorithm below shows why an overlap produces a local rejection rather than a second write.

```text
call(value)
    if a resolver is present, reject this attempt
    encode the value as JSON
    ask the host to copy and submit the bytes
    if refused, reject this attempt
    retain this Promise's resolver and rejector

on response(text)
    take the current resolver and clear its slot
    parse the copied text
    resolve with the value or reject on a parse error
```

The resolver is installed after the synchronous host callback returns. The completion signal runs on the same client entrypoint. It cannot execute another JavaScript receiver in the middle of that synchronous call. Clearing the pending slot before resolving means that a continuation can initiate the next call immediately. The V8 host performs a microtask checkpoint so that the continuation can run without an unrelated future input event.

## The provider state machine

The native provider uses four phases. They describe one session, so the provider can have several sessions at different points in their lifetimes.

| Phase | Owned state | Transition |
|---|---|---|
| Idle | An available mapping | A bounded, nonempty submit copies the value |
| Pending | A private request and token | A local signal schedules the handler |
| Running | A dispatched operation | The handler supplies the matching token and response |
| Ready | A private response | The client obtains the bytes and returns to idle |

The request token is a counter allocated at the provider. Completion searches the list of current sessions for a running operation with that token. A session removes its list entry on destruction. Holding a pointer to a session in an outstanding JavaScript continuation would couple the lifetime of the client connection to the lifetime of arbitrary script execution. Looking up the token at completion avoids retaining that pointer.

This is a bounded laboratory design. The token is an unsigned integer. We did not exercise wraparound, forced disconnection during a long-running callback or provider termination with an unresolved client. The code has no distributed cancellation protocol. A caller that needs independent concurrent requests can use independent sessions. A future multiplexed transport would also need accounting for buffered replies, deadlines and abandoned work.

## The guest trace

The test ran on Sculpt with base-hw, two KVM virtual CPUs and 8 GiB guest RAM. Both client roles reported standalone V8 12.2.281.28. The source-built engine archive was reused from the prepared development tree. No renderer participated. The provider performed an echo so the test could compare both the identity and the complete body.

```text
records echo token=1 bytes=12317
records echo token=2 bytes=12318
records echo token=3 bytes=19
CHANNEL PASS svc_beta utf8=12288 overlap=busy oversize=rejected reuse=yes
records echo token=4 bytes=20
CHANNEL PASS svc_alpha utf8=12288 overlap=busy oversize=rejected reuse=yes
```

The text field occupied 12,288 bytes because each of these Unicode characters uses three UTF-8 bytes. The rest of the request consisted of JSON syntax and the role name. The next operation contained only the role. The provider processed four operations across both clients. Each client also attempted an overlapping request and a string of 65,536 ASCII characters. JSON adds quotes to that string, so it cannot fit. Neither rejected attempt consumed a new provider token.

This ordering demonstrates concurrent clients with independent replies. It does not measure simultaneous execution on two processors or establish throughput. The provider processes signals on one entrypoint. A long-running handler can delay service for other clients. The next experiment deliberately uses that serialization to protect a SQLite connection owned by a single component.

## Reproduction and review

From a prepared source checkout run the GENODE-021 build script with the argument `channel`. The script invokes the native component and V8 builds, stages both clients, validates the deployment and requests the common image packer. The readback examines the files in the resulting partition. The measured image had SHA-256 `4abaead3b7a87e28e1ce269d25d4c16a6b8539d2344769d111b754cf0980e6e3`.

Run `02-boot.sh channel rpc21a` in tmux. Look for both pass lines in the serial output. Change the body in the client script to contain a different UTF-8 sequence and predict the length from the serialized value before repeating the test. The exercise distinguishes the byte length seen by the native host from the number of characters displayed by a user.

Review the server copy, the client copy and the order in which pending state is cleared. Those three locations explain why the same session can carry a large request, reject a second operation and then successfully carry another request.

## Source and evidence

- [genode/repos/gems/experiments/services/include/channel.h](https://github.com/wesen/sculpt-lab/blob/22bc2d88a8a3fc19292ece2c7c8fe38e7fcb17eb/genode/repos/gems/experiments/services/include/channel.h) — Native session state, copies and signal ownership
- [genode/repos/gems/experiments/services/include/agent.h](https://github.com/wesen/sculpt-lab/blob/22bc2d88a8a3fc19292ece2c7c8fe38e7fcb17eb/genode/repos/gems/experiments/services/include/agent.h) — V8 callback registration
- [genode/repos/gems/experiments/services/js/runtime.js](https://github.com/wesen/sculpt-lab/blob/22bc2d88a8a3fc19292ece2c7c8fe38e7fcb17eb/genode/repos/gems/experiments/services/js/runtime.js) — Promise lifecycle
- [genode/repos/gems/experiments/services/js/check.js](https://github.com/wesen/sculpt-lab/blob/22bc2d88a8a3fc19292ece2c7c8fe38e7fcb17eb/genode/repos/gems/experiments/services/js/check.js) — Two-client workload
- [ttmp/2026/12/18/GENODE-021--asynchronous-genode-services-for-standalone-v8/sources/channel.txt](https://github.com/wesen/sculpt-lab/blob/22bc2d88a8a3fc19292ece2c7c8fe38e7fcb17eb/ttmp/2026/12/18/GENODE-021--asynchronous-genode-services-for-standalone-v8/sources/channel.txt) — Extract from the guest run
- [ttmp/2026/12/18/GENODE-021--asynchronous-genode-services-for-standalone-v8/scripts/01-build.sh](https://github.com/wesen/sculpt-lab/blob/22bc2d88a8a3fc19292ece2c7c8fe38e7fcb17eb/ttmp/2026/12/18/GENODE-021--asynchronous-genode-services-for-standalone-v8/scripts/01-build.sh) — Image assembly
