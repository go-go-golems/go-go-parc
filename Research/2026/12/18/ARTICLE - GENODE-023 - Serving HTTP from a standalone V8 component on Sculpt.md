---
title: "Serving HTTP from a standalone V8 component on Sculpt"
created: 2026-12-18
type: article
status: active
tags: [article, genode, v8, sculpt]
tickets: [GENODE-023]
---

# Serving HTTP from a standalone V8 component on Sculpt

A web server in a standalone V8 isolate needs an execution model for two kinds of waiting. A TCP request may arrive in pieces. After JavaScript sees the complete request, the database may take another entrypoint turn to produce the answer. The server in Sculpt Lab leaves both waits outside the JavaScript call stack. A native host advances the socket, and a Genode session resumes a pending Promise.

This chapter follows a single JSON write from a host running Linux into a base-hw guest. It also describes a reproducible routing error that left the listener running and unreachable. The evidence comes from the notebook image, two virtual CPUs, 8 GiB of guest RAM and a QEMU user network with a loopback forward.

## What executes where

The process called http runs the js_service executable. Its startup code initializes ICU, allocates a V8 isolate, compiles the trusted service script, binds a narrow native callback and enters the service role. The application child runs the same executable with different JavaScript and session routes. A third child called records links SQLite. It opens the database on a private filesystem. The database handle never exists in either isolate.

```mermaid
sequenceDiagram
    participant H as Host browser
    participant N as QEMU and Sculpt
    participant S as http
    participant A as application
    participant R as records
    H->>N: POST /api
    N->>S: TCP stream on port 80
    S->>S: Accumulate and check the request
    S->>A: Report submit with JSON
    A->>R: Conditional document command
    R-->>A: Response signal and result
    A-->>S: Response signal and result
    S-->>H: JSON with byte count and connection close
```

The network component can submit application commands. It has no filesystem route to the notebook volume. The application can request a database operation and serve clients. It has no Nic session. These properties come from the deploy graph and the package requirements. Reusing a binary does not imply sharing an address space, V8 heap or set of session capabilities.

## The first packet and the first failure

The host connects to 127.0.0.1 on port 8080. QEMU forwards that connection to port 80 on the guest uplink. Sculpt's router has a rule forwarding uplink TCP port 80 to the http domain at 10.0.80.2. A DHCP server in this domain offers that address. The router also has a default domain that can assign addresses in 10.0.1.0/24.

Our first configuration gave the child the right name and connected its Nic requirement to network. The serial log showed an HTTP listener, a DHCP address of 10.0.1.2 and one session on the default domain. The host timed out. A socket bound in that domain could never receive the packets sent to 10.0.80.2 by this rule.

We changed the destination of the Nic route to include an explicit session label.

```text
+ child http | pkg: lab/pkg/js_svc_http/local
  + connect
    + rtc         | + child system_clock
    + rm          | + parent
    + nic         | + child network | label: http
    + report call | + child application
```

The new log reported 10.0.80.2 with gateway 10.0.80.1. The same host test read a 22-byte JSON health response. This comparison isolates an important configuration distinction. A component name identifies a child in the deployment. A session label participates in routing a particular service connection. A successful bind establishes a local endpoint and tells us little about the route to it.

## Framing a byte stream

The supported client issues HTTP/1.1 GET requests or a JSON POST with a known Content-Length. A connection carries one request. A peer object stores the socket descriptor, acceptance time, accumulated bytes, parsed route, reply bytes and the next unsent offset. An incomplete request retains its state across callbacks. A send that makes partial progress advances only the offset.

The host uses the existing 65,536-byte session capacity as its request bound, including headers. The bound prevents receiving a request that cannot be submitted through the downstream transport. A single read uses the existing 4 KiB scratch size. Four kilobytes has no special significance to HTTP. The receiving loop must accept the header delimiter split between two reads, a body that begins in the final header read and a multibyte character split between reads.

```text
on an input opportunity
    append available bytes to this peer
    find the end of the header block
    check the request line, host and body framing
    wait until the declared body is complete
    retain the route and remove the headers
    dispatch once when the application channel is free
```

The parser keeps the data in a native byte string until the body length matches. JavaScript receives a decoded string and parses the JSON. For a response, the host converts the JavaScript string to UTF-8 and calculates Content-Length from the resulting byte buffer. Counting JavaScript string elements would give the wrong answer for the test title Café.

There are two reader slots. The second slot serves a specific case in the test. One connection sends just the beginning of a method, and a complete health request on another connection must still succeed. Reader slots expire on the same five-second budget used by the host probe. The HTTP role has one outgoing application session, so at most one handler awaits an application reply at a time. This bound also makes a native pointer to the pending peer unambiguous. The peer remains allocated until the handler finishes. A stalled downstream service can therefore stall dispatch. The socket deadline is not a service cancellation protocol.

## Running the event handlers

Genode libc exposes the socket through the lwIP VFS plugin. The runtime declares the plugin ROM, the configuration mounts it under /socket and libc receives that path. The host makes the listener and accepted descriptors nonblocking. A timer signals the entrypoint and the handler uses Libc::with_libc to enter the libc context. The first version used a periodic signal. It produced a warning about a nested signal context. The measured version rearms a one-shot timer after the poll returns. Ten milliseconds is the requested delay between turns. It contributes directly to latency, particularly for fragmented requests. It is neither a measured scheduling guarantee nor an optimized setting.

The JavaScript handler serves the fixed document for GET / and answers GET /health locally. GET /api/notes requests a list. POST /api parses the supplied JSON and awaits the application session. The document is a trusted ROM read at startup. A URL cannot select a file on disk. Moving the page out of the JSON response path also permits a page larger than the Report buffer.

The Report client copies a complete command into the shared dataspace and submits the byte count. Later a signal causes the client to obtain the response. The runtime resolves the outstanding Promise and performs a microtask checkpoint. The suspended handler can then finish the HTTP response. An application-level queue serializes submissions from the network and the local editor to the one database connection.

## Reproduction and evidence

From a prepared Sculpt Lab Genode checkout, rebuild the Blink window with the ticket's 01-window.sh, then invoke the GENODE-021 build script with notebook. The image verifier checked 27 ELF files and the packaged depot paths for Qt. The measured image hash begins with 0b2e81b4. In a dedicated terminal or tmux session run the GENODE-021 boot script with the arguments below. Run the Python probe from a second terminal after the listener appears.

```sh
bash "$S21/02-boot.sh" notebook web23b "" notebook
python3 -B "$S23/02-check.py"
```

Here S21 and S23 refer to the respective ticket script directories. The empty disk argument selects a disposable snapshot. The final notebook argument enables the loopback forward. The test creates a document, so start with an empty snapshot for a repeatable listing.

| Observation | Measured result |
|---|---|
| Health while another request was partial | 200, 22 bytes |
| Packaged diagnostic document | 200, 189 bytes |
| Split UTF-8 create | 200, 86 bytes |
| List after insertion | 200, 77 bytes |
| Wrong origin, duplicate length or transfer coding | Each rejected before application dispatch |
| Malformed JSON and unavailable integrity operation | Both rejected |
| Unknown route, followed by health | 404 followed by 200 |

TCP can coalesce writes. The probe separates writes in time and verifies the final result. It cannot prove a particular segmentation at the virtual NIC. The result establishes end-to-end behavior for this workload.

## Scope of the result

The host forward is loopback-only. The service checks Host and the JSON POST origin, accepts no arbitrary SQL and serves a single packaged page. Those checks do not authenticate a local client. There is no TLS endpoint or multi-user access policy. Use synthetic data. The evidence establishes that a standalone V8 process can handle real HTTP requests, call an independent Genode service asynchronously and return persisted application data. The next measurement replaces the small diagnostic document with the complete editor and compares two independent user interfaces.

## Source and evidence

- [genode/repos/gems/experiments/services/include/http.h](https://github.com/wesen/sculpt-lab/blob/15a969c29c08f22ec388545ece4a5df82be7f75d/genode/repos/gems/experiments/services/include/http.h) — Socket state machine
- [genode/repos/gems/experiments/services/js/http.js](https://github.com/wesen/sculpt-lab/blob/15a969c29c08f22ec388545ece4a5df82be7f75d/genode/repos/gems/experiments/services/js/http.js) — HTTP routes
- [genode/repos/gems/sculpt/deploy/notebook](https://github.com/wesen/sculpt-lab/blob/15a969c29c08f22ec388545ece4a5df82be7f75d/genode/repos/gems/sculpt/deploy/notebook) — Session destinations
- [ttmp/2026/12/18/GENODE-023--serving-http-with-v8-on-sculpt/scripts/02-check.py](https://github.com/wesen/sculpt-lab/blob/15a969c29c08f22ec388545ece4a5df82be7f75d/ttmp/2026/12/18/GENODE-023--serving-http-with-v8-on-sculpt/scripts/02-check.py) — Host test
- [ttmp/2026/12/18/GENODE-023--serving-http-with-v8-on-sculpt/sources/http.txt](https://github.com/wesen/sculpt-lab/blob/15a969c29c08f22ec388545ece4a5df82be7f75d/ttmp/2026/12/18/GENODE-023--serving-http-with-v8-on-sculpt/sources/http.txt) — Measured responses
