---
title: "Slop on f: Systemd, Tailnet OIDC, and the Codex Agent Boundary"
aliases:
  - "Local slop systemd and Tailscale deployment"
tags:
  - project-report
  - slop
  - systemd
  - tailscale
  - oidc
  - llm
type: project-report
status: active
created: 2026-12-09
repo: /home/manuel/code/wesen/slop-worktrees/codex-agent-responses
---

# Slop on f: Systemd, Tailnet OIDC, and the Codex Agent Boundary

Running an AI-enabled application locally involves several independent systems: a long-lived server process, a browser origin for each security role, model credentials, application storage, and a way for the operator to authenticate. Sharing that server over a network adds DNS, TLS, a real identity provider, and restrictions on which network interface accepts connections. A single successful HTTP response does not establish that all of those systems agree.

This project created two slop-computer installations on the Linux machine `f`. The first is a loopback-only development server with local sign-in. The second is a separate systemd-managed server using OIDC and HTTPS on the machine's Tailscale address. Both use the operator's Pi model configuration and a locally patched slop binary. JigCAD is published to both, but their stores, logins and data are independent.

At the recorded checkpoint, the localhost JigCAD agent returned `HELLO` using `openai-codex/gpt-6-astra`. The Tailscale installation served JigCAD to an anonymous browser and completed an administrator CLI device login. A separate one-shot `sample` request explicitly selecting Astra failed with a generic provider error, while a DeepSeek control succeeded. Those are different execution paths and different pieces of evidence.

## 1. What a slop installation owns

Slop hosts an application as a file tree in a **store**. A push creates or reuses a snapshot of that tree; a mount associates the store with a path on a live host; grants decide who may view it; capability policy and LLM budgets decide whether a viewer may ask a model to run. These operations are separate. Publishing code does not make it publicly readable, and granting view access does not authorize model spending.

JigCAD is packaged as a page-only app with `agent` and `downloads` capabilities. Its CAD workbench and its page-side `eval` tool run in the browser. Slop holds agent sessions and performs model calls through the Pi backend. The Pi directory contains a model catalog and authentication material; it is server configuration, not app content, and is not pushed to the JigCAD store.

Two local processes were used instead of changing the original development instance in place:

| Property | Loopback development instance | Tailscale OIDC instance |
|---|---|---|
| User service | `slop-local.service` | `slop-f.service` |
| Backend listener | `127.0.0.1:18300` | `127.0.0.1:18343` |
| Data | `~/.local/share/slop-local` | `~/.local/share/slop-f` |
| Identity | Development local sign-in | ZITADEL OIDC, signup approval |
| Browser access | `http://apps.localhost:18300` | `https://apps.slop.f.scapegoat.dev` over Tailscale |
| CLI remote | `local` | `f` |

The table is not only a list of ports. It describes separate state and authorization domains. A user and a conversation created in one instance are not automatically present in the other. The named CLI remotes select where a command goes; they do not synchronize stores.

```mermaid
flowchart LR
  L[Local browser] --> D[Development slop :18300]
  T[Tailnet browser] --> C[Caddy on f Tailscale :443]
  C --> F[OIDC slop on 127.0.0.1:18343]
  F --> Z[ZITADEL]
  F --> PI[Pi model configuration]
  D --> PI
  D --> DDB[(Local development data)]
  F --> FDB[(f OIDC data)]
```

## 2. A persistent development process

The first installation uses a systemd **user** service. It runs under the account that already owns the Pi configuration, without a root service or a second copy of the credentials. User lingering was already enabled, allowing the user manager to remain active independently of an interactive login.

The service copies the selected slop binary to a service-specific path and executes it with arguments equivalent to:

```ini
ExecStart=%h/.local/lib/slop-local/slop serve --local --llm pi \
  --data %h/.local/share/slop-local --listen 127.0.0.1:18300 \
  --admin-email jig@example.test
Restart=on-failure
```

In the actual unit the `ExecStart` is one line. The separate executable path makes upgrades deliberate: replacing the installed CLI does not automatically replace this server binary. It also means the operator must intentionally update and restart the service to receive server fixes. The copied binary included the local Codex agent change described later; it was not a generally released slop build.

The initial startup exposed an important systemd distinction. `Type=simple` reports the process active when it starts, not when its HTTP listener is ready. The first immediate `curl` returned connection error 7. The subsequent journal showed `Pi models ready (Geppetto): 61` and the server's host list; a subsequent health check and socket inspection succeeded. The number of catalogued models is not evidence that every provider credential works. That requires a real model call.

The development server provides separate host roles under localhost:

```text
main     http://slop.localhost:18300
live     http://apps.localhost:18300
static   http://site.localhost:18300
sandbox  *.sbx.localhost:18300
```

Host separation is significant to slop's routing and browser-origin model. It is not necessary to publish these names in public DNS for this development setup, but the browser must resolve the relevant `.localhost` names to loopback.

### Why local sign-in must stay local

`slop serve --local` accepts an email without proving ownership. With `jig@example.test` configured as an administrator, a visitor who can reach that form can claim that address. Loopback binding limits network exposure; it does not make this a strong multi-user authentication system, and it does not protect against every local-user or browser-origin attack. The development server must not be forwarded to the LAN or tailnet as though it had real authentication.

The public-facing requirement was handled by a second process with `local: false`, not by exposing the development service. The development data directory and its generated secret key need backup. Losing the key affects encrypted app secrets and sandbox-origin derivation; a running service and a persistent directory alone are not a recovery plan.

## 3. Choosing the network names

The operator wanted names under `scapegoat.dev` that resolve to `f`'s Tailscale address. Tailscale's `f.tail879302.ts.net` resolved to `100.72.131.20`. Three Terraform-managed CNAME records were added:

```text
slop.f.scapegoat.dev          → f.tail879302.ts.net
*.slop.f.scapegoat.dev        → f.tail879302.ts.net
*.sbx.slop.f.scapegoat.dev    → f.tail879302.ts.net
```

The intended main, app, static and per-store sandbox names resolve through those records. A saved Terraform plan was checked to contain exactly three creations and no changes or deletions before it was applied. Queries for the main, apps, site and a representative sandbox name returned the Tailscale address. The DNS change was committed as `d11eefa` and merged in [Terraform PR #46](https://github.com/wesen/terraform/pull/46).

DNS wildcard matching is not a recursive glob facility, and TLS wildcard matching has its own rules. In particular, a certificate for a single wildcard level does not automatically authenticate a host at an additional level. Slop requires dynamic names below its sandbox suffix, so the certificate explicitly contains `*.sbx.slop.f.scapegoat.dev` in addition to the concrete main, apps and site names.

A DNS answer containing a Tailscale address is not a network tunnel. The request still needs a route and permission to reach that address. The observed checks ran from `f`; independent access from another tailnet device and direct Wi-Fi access without Tailscale were not established. The HTTPS proxy's bind address is the current Tailscale IP, so an IP change requires updating the local configuration and restarting or reloading it.

## 4. OIDC separates identity from the listener

The second server uses `https://auth.slop.boutique`, the same ZITADEL issuer and organization scope used by the crib deployment. Terraform registered a **separate public PKCE client** for `f`:

```text
redirect:    https://slop.f.scapegoat.dev/auth/callback
logout:      https://slop.f.scapegoat.dev/
grant:       authorization code with PKCE
```

A separate client avoids widening another slop installation's callback allowlist. The OIDC plan contained one new resource and no modifications or deletions; it was applied and committed as `cc37e58` in [Terraform PR #47](https://github.com/wesen/terraform/pull/47). The server configuration sets `local: false`, an explicit admin email and `signup: approval`. New identities therefore do not acquire ordinary access merely by authenticating with the upstream provider.

A login request to the new main host redirected to ZITADEL with the expected `redirect_uri` and `code_challenge_method=S256`. The disabled development endpoint returned 404 to `POST /auth/local`. The operator subsequently completed a CLI device grant, and `slop whoami --server f` identified the expected admin. The record establishes a successful OIDC-backed CLI identity, not which external provider the user chose. It does not establish an authenticated browser agent test on `f`.

## 5. TLS issuance, proxying and certificate refresh

Crib already operated cert-manager with DNS-01 validation for `scapegoat.dev`. A separate Certificate resource, `slop/slop-f-tls`, was added to crib GitOps for the four `f` host roles. It was committed as `bbf8dbf` and merged in [crib PR #17](https://github.com/wesen/crib-k3s/pull/17). Its observed certificate expiry was 2027-03-09T20:29:43Z.

The server on `f` does not terminate TLS directly. A systemd-managed Caddy container binds `100.72.131.20:443`, accepts the configured HTTPS names, and proxies to `127.0.0.1:18343`. Its reverse-proxy configuration uses `flush_interval -1` to avoid buffering streamed model responses. The container uses host networking, a read-only filesystem, the local UID, and drops capabilities other than `NET_BIND_SERVICE`. Host networking gives the proxy access to the host network namespace; it is a relevant security property, not merely an implementation detail. The actual listener check showed port 443 on the Tailscale address and the backend on loopback, rather than a listener on all interfaces.

Certificate delivery uses a user-level oneshot service and timer. Every six hours, `slop-f-tls.service` reads the Ready certificate and corresponding Kubernetes Secret from crib through the operator's kubeconfig. A local script writes the certificate and private key under `~/.config/slop-f/tls`, checks that the certificate has at least one day remaining and that the public keys match, then reloads a running Caddy process. The private directory is mode 0700 and the files are mode 0600. Even when the bytes are unchanged, the script retries the reload, so a failed earlier reload is not permanently hidden by a byte-comparison shortcut.

This design has explicit dependencies. Certificate refresh requires crib, its DNS-01 issuer, Tailscale connectivity and the local Kubernetes credential. The current kubeconfig has broader cluster access than reading one Certificate and Secret requires. A narrowly scoped credential and alerting for refresh failure or approaching expiry are outstanding work. The local systemd units, Caddy configuration and sync script are machine state and need backup independently of the GitOps Certificate resource.

### Two startup failures and what they established

The first wait for `slop-f-tls` returned NotFound because Argo had not created it yet. Waiting for the resource to exist and then waiting for its Ready condition succeeded. Existence and readiness are separate observations.

The first proxy start failed with:

```text
loading certificates: open /tls/tls.crt: permission denied
```

The container had dropped discretionary-access override capability and could not read the user's mode-0600 files as its initial identity. Running the container with the local UID/GID and matching ownership for its temporary directories resolved that failure while retaining restrictive file modes. An immediate HTTP check after systemd marked the service active also failed before Caddy bound its socket; a subsequent readiness check succeeded. Neither `systemctl is-active` nor a validated configuration alone proves a listener is ready.

## 6. Publishing the application and controlling model use

The `f` CLI login was approved, and `slop whoami --server f` returned the configured administrator. The target store list was empty. JigCAD was built with `make slop-app`, then published to a newly created `jigcad` store with `--ifAt 0`, mounted at `/jigcad` on the live host, and granted `@guest view`. The admin `sample` policy cell was enabled; guest model spending was not.

The resulting app is at:

```text
https://apps.slop.f.scapegoat.dev/jigcad
```

`slop app status jigcad --server f` reported snapshot 1, `broken: ""`, and the `agent` and `downloads` capabilities. An anonymous browser displayed Guest, loaded the `A-01 A box with walls` preset and showed the workbench status `ok`. The page being visible does not mean that guests can run the agent: slop uses the `sample` policy cell for agent spending, and the guest cell remained off.

The CLI keeps named remotes for `local`, `f`, `crib` and `yolo`. The default remained yolo during setup. A safe operational pattern is to select the target explicitly:

```bash
slop app status jigcad --server f
slop policy ls jigcad --server f
slop app status jigcad --server local
```

`slop push` replaces a target store's file tree. Naming the remote is therefore not cosmetic; it prevents an update intended for a local instance from overwriting the store on a different server. Session histories and stored app data stay on their respective servers.

## 7. Astra, Codex and two inference paths

The earlier Codex issue was a request-construction problem, not a modification to the Astra model. OpenAI Codex Responses calls returned an error requiring `store: false`. The local slop fix, commit `7022ba2f` on `task/codex-agent-responses`, wraps the **agent engine** for Codex Responses models and sets that field on each inference turn while preserving other OpenAI overrides. A targeted unit test checks the resulting configuration. The fix was local and unmerged at this checkpoint.

A real local browser agent test selected `openai-codex/gpt-6-astra` and low thinking, sent `Reply with exactly HELLO, with no tool calls.`, and obtained `HELLO`. The browser test's wait helper initially timed out because it did not locate text inside the app iframe; a subsequent accessibility search showed the completed reply. That result verifies a simple agent round on the loopback instance. It does not verify tool execution or image transport.

The user then requested a test of the distinct `sample` path on `f`:

```bash
slop sample run 'Reply with exactly READY.' \
  --model openai-codex/gpt-6-astra --effort low --maxTokens 128 --server f
```

It failed with:

```text
upstream_error: The model provider request failed. Retry or choose another model.
```

The inspected service journal did not reveal the underlying provider error. A control request on the same server explicitly selected `lunaroute/deepseek-4.1-flash` and returned `READY`, reporting that model and 36 input plus 14 output tokens. This control shows that one provider route, the server and the caller's budget worked. It does not prove that Astra's credentials or request serialization were valid. The sample failure is consistent with a difference between the patched agent path and the sample path, but the generic error is insufficient to identify its cause. The next investigation should trace error wrapping and the actual Codex sample request before changing behavior or logging sensitive data.

## 8. Validation and unfinished work

| Check | Observed result | Boundary of the claim |
|---|---|---|
| Development service | Active, loopback listener, Pi reported 61 models | Startup does not verify all providers |
| Local Astra agent | `HELLO` from a real low-thinking turn | No tool, attachment or `look()` verification |
| `f` TLS and routing | HTTPS readiness returned `{"ok":true}`; configured host TLS handshakes succeeded | A second tailnet device and LAN-only client were not tested |
| OIDC | ZITADEL redirect and admin CLI device login succeeded; local sign-in endpoint disabled | External provider choice and authenticated JigCAD browser path were not verified |
| `f` JigCAD | Snapshot 1 activated; anonymous default preset loaded | Guest AI spending is deliberately disabled |
| `f` model sample | DeepSeek control returned `READY` | Astra sample returned a generic upstream error |
| Certificate operations | Crib Certificate Ready; local timer active | No expiry alerting or least-privilege kubeconfig yet |

The most important remaining work is to diagnose the Codex sample failure, test the authenticated `f` agent including a frontend tool and both image directions, and validate the route from another tailnet device. The deployment also needs certificate-expiry monitoring, a scoped Kubernetes credential, a tested backup procedure, and an explicit plan for Tailscale IP changes. The `f` configuration is documented as an installation-specific example rather than an automated portable installer; macOS service instructions were explicitly deferred.

The architecture is useful because each result can be attributed to a particular boundary. DNS resolution identifies where a client attempts to connect. TLS establishes the server identity for a hostname. OIDC establishes a user identity for one slop installation. A store grant determines whether that identity may open an application. Agent policy and budget determine model access. A model response then tests a provider path, but only the tool and image exercises test the rest of the agent loop. Keeping those claims separate makes failures diagnosable and prevents a healthy process from being mistaken for a fully verified application.

## Source and review map

- `/home/manuel/code/wesen/go-go-golems/jig/ttmp/2026/12/07/JIG-031--jigcad-as-a-slop-computer-app/diary.md`, Steps 10–13 — systemd setup, DNS, OIDC/TLS deployment, JigCAD publication and sample test, including failures.
- `/home/manuel/code/wesen/slop-worktrees/codex-agent-responses/doc/local-systemd.md` — Linux development playbook and the `f`-specific Tailscale/OIDC example.
- `/home/manuel/code/wesen/slop-worktrees/codex-agent-responses/pkg/llm/gepp/engine.go` and `engine_codex_test.go` — the local Codex agent fix and targeted test.
- `/home/manuel/.config/systemd/user/slop-local.service`, `slop-f.service`, `slop-f-proxy.service`, `slop-f-tls.service`, `slop-f-tls.timer` — host-local service definitions; `/home/manuel/.config/slop-f/` and `/home/manuel/.local/lib/slop-f/` contain proxy and certificate-sync configuration. Private material must not be copied into reports or Git.
- `/home/manuel/code/wesen/terraform/dns/zones/scapegoat-dev/envs/prod/main.tf` and `zitadel/francois/envs/slop/main.tf` — DNS records and OIDC client declarations.
- `/home/manuel/code/wesen/crib-k3s/gitops/kustomize/slop/f-certificate.yaml` — crib-managed certificate request.
- [[PROJECT REPORT - slop on crib - OIDC, Isolated App Origins, and Recovering Certificate Automation]] — the earlier crib deployment and certificate recovery.
