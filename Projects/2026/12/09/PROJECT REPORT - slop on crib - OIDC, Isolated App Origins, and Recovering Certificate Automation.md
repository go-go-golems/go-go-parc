---
title: "Slop on Crib: OIDC, Isolated App Origins, and Recovering Certificate Automation"
aliases:
  - "Crib slop deployment"
tags:
  - project-report
  - slop
  - kubernetes
  - oidc
  - tls
  - gitops
type: project-report
status: active
created: 2026-12-09
repo: /home/manuel/code/wesen/crib-k3s
---

# Slop on Crib: OIDC, Isolated App Origins, and Recovering Certificate Automation

A hosted application is not ready merely because its process is running. Its address must resolve, its TLS certificate must match that address, the authentication provider must accept its callback, the service must retain its state, and the application must be accessible under the intended permissions. This deployment of slop-computer to the crib k3s cluster required each of those boundaries to be configured and checked independently.

The result is a separate slop installation at `https://slop.crib.scapegoat.dev` and an anonymously viewable JigCAD workbench at `https://apps.slop.crib.scapegoat.dev/jigcad`. The system uses the same ZITADEL organization as the existing yolo deployment but has a distinct OIDC client, database, app stores, sessions and budgets. It is reached through the crib Tailscale address; access from a LAN-only client without tailnet routing has not been demonstrated.

This report records the work through the CRIB-008 deployment and verification checkpoint. A direct real-model sample succeeded, but the authenticated browser agent, frontend tool loop and image paths were not tested on crib. The report preserves that distinction rather than treating a healthy pod as proof of the whole product.

## 1. What slop hosts, and where the work runs

Slop-computer hosts applications in versioned stores. An app store contains an `app.json` manifest and its assets. A snapshot records a particular tree; a mount makes a store reachable at a path on a live host; grants and capability policy determine who can open the app and use its functions. The app and the server are separate deployment units: publishing browser files does not update slop's server binary, model credentials or server-side APIs.

JigCAD is a browser CAD workbench. Its OpenCascade worker, numeric WASM, rendering and agent tool execution run in the browser. Slop hosts the workbench and supplies the server-held agent session and model calls. In this deployment the workbench is page-only: it does not require a JigCAD-specific actor in the slop server.

```mermaid
flowchart LR
  U[Browser on tailnet] --> DNS[DNS and Traefik TLS]
  DNS --> S[Crib slop service]
  S --> P[(Persistent volume)]
  S --> Z[ZITADEL OIDC]
  Z --> G[Google or other configured IdP]
  S --> M[Pi model provider]
  S --> W[JigCAD page and sandbox origins]
  W --> B[Browser CAD worker and tool execution]
```

The diagram separates identity, server state and model transport. A Google login is mediated by ZITADEL; the provider does not directly authenticate to the JigCAD page. A model call can succeed even if the page-side tool loop fails, because those are different paths.

## 2. Slop's four host roles

The slop server chooses a request's role from its `Host` header. The crib deployment therefore defines distinct names:

| Role | Host | Responsibility |
|---|---|---|
| Main | `slop.crib.scapegoat.dev` | Sign-in, OIDC callback, CLI API and administration |
| Live | `apps.slop.crib.scapegoat.dev` | Mounted applications and the user-facing shell |
| Static | `site.slop.crib.scapegoat.dev` | Published static content |
| Sandbox | `*.sbx.slop.crib.scapegoat.dev` | Separate app origins within the live shell |

The sandbox name is a security boundary. Browser origins are determined by scheme, host and port; allocating per-store sandbox hosts prevents unrelated app pages from sharing an origin merely because they are served by the same slop process. Traefik must preserve the requested hostname, and its TLS certificate must cover the exact names browsers use.

The existing crib record and certificate were `*.crib.scapegoat.dev`. A wildcard certificate for that pattern covers a single label, such as `slop.crib.scapegoat.dev`, but not `apps.slop.crib.scapegoat.dev` or a host below `sbx.slop.crib.scapegoat.dev`. The deployment therefore defines an explicit main A record, `*.slop.crib` for nested main-role siblings, and `*.sbx.slop.crib` for dynamic sandbox names, all pointing to the existing crib Tailscale address `100.67.90.12`. Explicitly defining the main A record also avoids relying on the broader wildcard after creating nodes beneath `slop.crib`.

Terraform's DNS plan showed exactly three additions and no changes or deletions. After applying it, DNS lookups for the main, live, static and a representative sandbox hostname returned the Tailscale address. A public DNS answer containing a private tailnet address is not equivalent to public connectivity: a client must still have a route to that address. A separate LAN routing or split-DNS design remains open.

## 3. Identity: one provider, separate application clients

Yolo uses `https://auth.slop.boutique` as its ZITADEL issuer and requests the existing organization scope. The Terraform repository already defined separate authorization-code-with-PKCE web clients for yolo and a DGX instance. Crib follows that pattern with its own `slop-crib` client:

```text
redirect URI:             https://slop.crib.scapegoat.dev/auth/callback
post-logout redirect URI: https://slop.crib.scapegoat.dev/
grant:                    authorization code with PKCE
```

A separate client confines the crib callback registration without editing the yolo client. Terraform's reviewed plan contained one new client and no modifications or deletions. The server's client ID is delivered as a file; its configuration uses HTTPS, `signup: approval`, the existing organization scope and an explicit admin email. Development sign-in is not enabled.

Google OAuth and slop's OIDC client occupy different protocol relationships. Slop redirects to ZITADEL as its identity provider; if the user chooses Google, ZITADEL redirects to Google using the organization-level Google provider. The existing Terraform and vault reports describe that provider and its secret management. Creating a new slop callback does not by itself require registering a new Google client. The new ZITADEL login page displayed Google and GitHub, and the operator completed a CLI device login as the crib admin. The record does not establish which provider the operator selected, so it does not claim a completed Google-specific login test.

A successful login creates a local slop identity and session. It does not synchronize yolo's app stores, grants, conversations or budgets into crib. Those remain separate installations even when an individual signs in with the same upstream identity.

## 4. The certificate automation failure

The initial cluster inspection was misleading if reduced to a single readiness field. The node and issuer were Ready, and the existing wildcard Certificate initially appeared Ready. The `platform-cert-issuer` Argo application was nevertheless OutOfSync and Progressing. Its last sync reported that Kubernetes could not find the `VaultConnection`, `VaultAuth` and `VaultStaticSecret` custom resource definitions.

Those resources are supplied by the Vault Secrets Operator. The Git repository contained an Argo Application for the operator, but the Application and CRDs were absent from the running cluster. The existing Kubernetes DNS-token secret was present, which explained why inspecting only secret existence would not reveal the broken delivery path. It did not establish that the secret could refresh or that certificate renewal would succeed.

The repair installed the existing operator Application. Once its CRDs existed, the previous failed Argo sync still did not retry the same revision automatically. An explicit sync operation allowed the certificate configuration to reconcile. The DNS-token VaultStaticSecret then reported `SecretSynced`, Healthy and Ready. No secret value was printed during verification.

Reconciliation exposed an additional failure: the old wildcard certificate had expired on 2026-11-11. The old ACME order returned:

```text
404 urn:ietf:params:acme:error:malformed: No order for ID 568622477636
```

The failed issuance backoff status was cleared so cert-manager could create a fresh order. The resulting wildcard revision 3 expired on 2027-03-09, and the platform certificate application became Synced and Healthy. This recovery establishes that a fresh issuance succeeded at that point; it is not a substitute for monitoring future renewal or checking every namespace-specific copy of an older certificate.

The new slop certificate was then issued with the main, live and static names plus `*.sbx.slop.crib.scapegoat.dev`. The ACME challenges were DNS-01 challenges handled by the existing DigitalOcean-backed issuer. Its recorded expiry was 2027-03-09.

## 5. Secrets, persistence and the pod

The crib service uses an immutable slop image, `ghcr.io/go-go-golems/slop-computer:sha-d594659`, and a single `Recreate` deployment. A 5 GiB `local-path` persistent volume claim stores the server's database, store data and generated key material. The claim bound successfully. A persistent volume survives a pod replacement, but it is not a backup: node loss or accidental deletion requires a separately tested backup and restoration procedure.

The service runs as a non-root user, drops Linux capabilities, disables service-account token automounting for the workload and uses the runtime-default seccomp profile. Readiness and liveness probes call `/readyz` and `/healthz`. The first rollout check timed out while the node pulled the image; a subsequent check completed successfully. Initial missing-secret mount events resolved once the operator delivered the secrets. These timing failures are not evidence that the running service was ready earlier than the successful rollout.

Crib has a dedicated Vault AppRole and read-only policy for its own runtime and Pi paths. VaultStaticSecret resources copy those values into Kubernetes Secrets and trigger a deployment restart when configured values change. Provider configuration was copied from the existing slop provider configuration into the separate crib Vault path through a pipe without printing the values. That is operational separation of the secret paths, not proof of independent provider credentials: the underlying provider credentials were shared. The bootstrap AppRole SecretID has no TTL; rotation and bootstrap recovery need an explicit operational procedure.

The OIDC client ID and Pi files are mounted read-only, while Pi's files are copied into a writable private directory on the persistent volume before slop starts. This follows the yolo deployment's approach to provider files that may need locks or token updates. Proxy headers were not trusted in the crib configuration; forwarded client addresses should only be trusted after establishing that the proxy is the sole path to the service.

## 6. Publishing JigCAD and setting access

Once the operator completed the crib CLI device login, `slop whoami --server crib` identified an admin and the store list was empty. The deployment used the following sequence, abbreviated to the operations that affect the app:

```bash
make slop-app
slop store new jigcad --server crib
slop push build/slop-app --store jigcad --server crib --ifAt 0 \
  -m 'Deploy JigCAD to crib'
slop app status jigcad --server crib
slop mount set apps.slop.crib.scapegoat.dev /jigcad jigcad --server crib
slop policy set jigcad sample @admin on --server crib
slop grant set jigcad @guest view --server crib
```

The explicit `--server crib` is important because yolo remains another configured remote. `--ifAt 0` requires that the new store's ref not already exist; push replaces the target store's file tree. The app status reported snapshot 1 and `broken: ""`, with `agent` and `downloads` declared.

The last two operations grant different things. `@guest view` permits an anonymous visitor to open the mounted app. The `sample` policy cell governs model access for the agent capability; it remains off for guests and on for admins. Anonymous viewing therefore does not authorize anonymous model expenditure. A guest browser loaded the default `A-01 A box with walls` preset and showed status `ok`.

## 7. What was actually validated

| Boundary | Evidence at the checkpoint | What it does not establish |
|---|---|---|
| DNS | Main, live, static and a sandbox test name resolved to `100.67.90.12` | LAN-only routing without Tailscale |
| TLS and issuer | Shared wildcard renewed; slop certificate Ready; HTTPS `/readyz` returned `{"ok":true}` | Future renewal or all other namespace certificate copies |
| Kubernetes | Slop deployment 1/1; PVC bound; both slop VaultStaticSecrets Ready; Argo Synced/Healthy | Backup and recovery from node loss |
| Identity | Admin CLI device login completed; `slop whoami --server crib` returned the admin delegate | Which external IdP was used, or a separate Google-specific test |
| App activation | JigCAD snapshot 1, `broken: ""` | Successful agent or vision interpretation |
| Guest access | Anonymous browser loaded the default preset; guest view granted | Anonymous model access, which is deliberately off |
| Provider | A quick, low-effort `slop sample run` returned `READY` from `lunaroute/deepseek-4.1-flash` | Authenticated browser agent sessions, tool rounds or image transport |

The sample call used 38 input and 15 output tokens according to the returned usage. It verifies the server's Pi configuration and one model route. It does not execute JigCAD's `eval` tool or `look()`; the browser used for the guest check was not authenticated as admin. A subsequent test must sign into the live host, send an agent message, exercise a tool call and test image attachment and `look()` separately.

The image deployed on crib is the same merged agent-image-capable slop release used on yolo. It does not contain the separate local Codex agent-engine fix that sets `store: false`; Codex use remains a known possible failure until that fix is integrated and deployed. DeepSeek's successful sample does not resolve that provider-specific issue.

## 8. Operating and extending the installation

The CLI now has a `crib` remote alongside `yolo`. The instances should be addressed explicitly for state-changing commands:

```bash
slop app status jigcad --server crib
slop policy ls jigcad --server crib
slop app status jigcad --server yolo
kubectl --kubeconfig=/home/manuel/code/wesen/crib-k3s/kubeconfig.yaml \
  -n argocd get app slop platform-cert-issuer
```

The app's manifests are managed through crib's `main` GitOps branch. Infrastructure provisioning is split deliberately: Terraform owns the DNS records and the ZITADEL client; the crib repository owns the Kubernetes service, certificate request and application wiring; Vault supplies credentials. CRIB-008's diary records the bootstrap of the operator and the narrowly scoped live changes. The crib GitOps deployment was merged in [PR #15](https://github.com/wesen/crib-k3s/pull/15), and the Terraform changes in [PR #45](https://github.com/wesen/terraform/pull/45).

The next operational work is to test the authenticated JigCAD agent and its image paths, document and test AppRole rotation and PVC backups, verify certificate renewal and any remaining stale certificate copies, and decide how clients without Tailscale should reach crib. Each has a distinct acceptance criterion. A successful browser view should not be used as a substitute for any of them.

## Sources

- `/home/manuel/code/wesen/crib-k3s/ttmp/2026/12/09/CRIB-008--deploy-slop-computer-with-oidc-and-isolated-sandbox/` — design, tasks and chronological implementation diary.
- `/home/manuel/code/wesen/crib-k3s/gitops/kustomize/slop/resources.yaml` and `gitops/applications/slop.yaml` — deployed workload and Argo wiring.
- `/home/manuel/code/wesen/crib-k3s/gitops/kustomize/platform-cert-issuer/` — DNS-01 issuer and Vault-backed DNS token.
- `/home/manuel/code/wesen/terraform/zitadel/francois/envs/slop/main.tf` and `dns/zones/scapegoat-dev/envs/prod/main.tf` — separate OIDC client and DNS records.
- `/home/manuel/code/wesen/2026-03-27--hetzner-k3s/gitops/kustomize/slop/` on `origin/main` — yolo deployment reference.
- [[PROJECT REPORT - jigcad - Inspecting Compiled Geometry at the Pose You See]] — JigCAD's geometry and slop agent integration.
