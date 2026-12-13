---
title: "TrueNAS Kubernetes Firewall Failure and the Crib Restic Backup Outage"
aliases:
  - "Crib backup outage after the November 2026 reboot"
tags:
  - project
  - truenas
  - kubernetes
  - restic
  - tailscale
  - networking
status: active
type: project
created: 2026-12-13
repo: /home/manuel/code/wesen/crib-k3s
---

# TrueNAS Kubernetes Firewall Failure and the Crib Restic Backup Outage

A nightly restic backup from laptop `f` to the crib TrueNAS system stopped succeeding after November 7, 2026. The backup timer continued to run. Each attempt tried to reach the TrueNAS host over Tailscale and timed out. The investigation on December 13 traced the immediate outage through the TrueNAS Tailscale application to the Kubernetes API and then to an incomplete set of firewall rules on the TrueNAS host. Two narrow local accept rules restored the API paths, and Tailscale reconnected using its existing identity.

This report explains how the backup, Tailscale application, Kubernetes service address, and host firewall interact. It distinguishes the observed failure from the remaining question of why TrueNAS's expected accept rules disappeared. The backup has not yet been rerun, and the boot-time workaround has not been tested through a reboot.

> [!summary]
> - The last successful backup recorded in the laptop's service journal saved snapshot `424e5b68` on November 7 at 09:05 EST. The service completed at 09:10 EST.
> - On December 13, TrueNAS VM 106 was running and reachable on its LAN address. Its Kubernetes API was listening but requests to port 6443 timed out because the host firewall had a drop rule without the expected preceding internal accept rules.
> - Two loopback-scoped rules restored the local API paths. Tailscale started, reported its machine identity authorized, and answered a ping from the laptop.
> - TrueNAS Post Init tasks now recreate the two rules at boot. Their behavior after reboot and the next successful restic snapshot remain unverified.

## System architecture

The backup source is laptop `f`. A user-level systemd timer starts a oneshot service that runs `/home/manuel/.local/bin/restic-crib-backup`. Restic connects to a repository on TrueNAS through SFTP, which uses SSH as its transport. The destination hostname is `truenas-scale`, a Tailscale node with address `100.121.81.46`.

The physical Proxmox host `pve` runs TrueNAS as VM 106. TrueNAS is also reachable at `192.168.0.25` on the crib LAN. TrueNAS SCALE 23.10.2 runs its applications in a Kubernetes cluster managed by its own k3s process. This cluster is distinct from the separate crib k3s VM 301. The local `crib-k3s/kubeconfig.yaml` addresses the VM 301 cluster and does not administer the TrueNAS application cluster.

The Tailscale application runs as a Kubernetes pod in namespace `ix-tailscale`. It uses host networking and stores its Tailscale identity in the Kubernetes secret `tailscale-tailscale-secret`. At startup, the container must reach the Kubernetes API to retrieve that state. Its failure therefore prevents the host from joining the tailnet, even though TrueNAS and its LAN SSH service can remain available.

```mermaid
flowchart LR
    A[Laptop f systemd timer] --> B[restic backup over SFTP]
    B --> C[Tailscale truenas-scale]
    C --> D[TrueNAS SSH and restic repository]
    E[TrueNAS Tailscale pod] --> F[Kubernetes API and state secret]
    F --> G[Host firewall INPUT rules]
    H[Proxmox pve] --> I[TrueNAS VM 106]
    I --> D
    I --> E
```

A Kubernetes service supplies a stable virtual address for a set of endpoints. During this incident, the `kubernetes` service had cluster IP `172.17.0.1` on TCP port 443, with the actual API endpoint at `192.168.0.25:6443`. Local k3s components also accessed `127.0.0.1:6443`. Both local paths were relevant to recovery.

## Evidence and timeline

All laptop and Proxmox times below are Eastern. TrueNAS journal output was configured for Pacific time, three hours behind Eastern in December. The event dates are in 2026.

| Time | Evidence | Interpretation |
|---|---|---|
| Nov 7, 09:05 EST | Restic logged `snapshot 424e5b68 saved` | Last snapshot confirmed by the laptop service journal |
| Nov 7, 09:10 EST | The backup service finished successfully | Last complete service run found in that journal |
| Nov 7, 09:21 EST | Proxmox booted and started VM 106 | The host and TrueNAS restarted shortly after the last successful backup |
| Dec 13, 06:42 EST | Backup SSH to `truenas-scale` timed out | The most recent scheduled run failed |
| Dec 13 | Tailscale showed TrueNAS offline for 36 days | The peer outage aligned with the period since the November restart |
| Dec 13 | TrueNAS answered LAN ping and accepted SSH from Proxmox | The VM and its LAN network remained available |
| Dec 13 | Kubernetes API calls to `127.0.0.1:6443` timed out | The local cluster control path was impaired |
| Dec 13 | Local accept rule for loopback allowed `kubectl get nodes` to respond | A firewall rule was sufficient to restore the loopback API path |
| Dec 13 | Accept rule for local traffic to `192.168.0.25:6443` made the API return HTTP 401 to an unauthenticated request | The node-address API endpoint was reachable after the rule |
| Dec 13, 17:17 UTC | Tailscale logged `machineAuthorized=true` and `Startup complete` | The application reused its existing authorized identity |
| Dec 13 | Laptop Tailscale ping returned a response via `192.168.0.25` | Reachability was restored between the laptop and TrueNAS |

The November 7 reboot is a strong timing clue. It does not by itself explain what removed the accept rules. The service journal establishes the latest success on this laptop, but it does not rule out a separately initiated backup elsewhere. Repository contents were not queried during this investigation.

## Failure propagation

The timer was enabled for a daily 03:30 local schedule with up to 45 minutes of randomized delay. `Persistent=true` allows a missed scheduled run to be triggered later when the user service is available. Neither setting guarantees that the destination is reachable. On December 13, the service started at 06:40 EST and exited with status 255 after SSH timed out.

Proxmox listed TrueNAS as running. From `pve`, both ICMP and TCP port 22 worked against `192.168.0.25`. This evidence separated the VM and LAN SSH path from the Tailscale path. `tailscale status` on the laptop identified the TrueNAS peer as offline, while the TrueNAS host had no `tailscale0` interface and no visible Tailscale process at the time of inspection.

The Tailscale pod was in `CrashLoopBackOff`, a Kubernetes state in which repeated container failures are retried after increasing delays. The container runtime log showed the immediate failure when the pod attempted to look up `kubernetes.default.svc` through cluster DNS at `172.17.0.10` and then read its secret. The earlier error included `write: operation not permitted`. A subsequent attempt timed out when contacting the API service. Those observations do not establish an authentication failure.

At the same time, the Kubernetes node was initially `NotReady`. The kubelet repeatedly timed out when contacting `https://127.0.0.1:6443`, and projected service-account tokens could not be fetched. An OpenEBS ZFS plugin was also restarting. Its logged failure to get the node was consistent with the broken API path. The OpenEBS controller later reached `5/5 Running`, while the node plugin had not yet been confirmed healthy. These states concern the TrueNAS application cluster and are separate from the ZFS pool health result.

The host reported sufficient memory and free space. `zpool status -x` reported all pools healthy. Port 6443 appeared in the listening socket table, but a connection to the local API timed out. A listening socket establishes that a process has bound the port. It does not establish that packets reach the socket or that the application returns a response.

## The firewall rule and the two local paths

The TrueNAS `INPUT` chain contained a TCP port 6443 drop rule with the comment `iX Custom Rule to drop connection requests to k8s cluster from external sources`. Its displayed match had no source or interface restriction. Earlier rules in the chain could accept packets first, but the expected TrueNAS internal accept rules were absent from the displayed chain. Consequently the drop rule could match loopback packets as well as external packets.

The installed middleware source in `/usr/lib/python3/dist-packages/middlewared/plugins/kubernetes_linux/lifecycle.py` defines the intended sequence. Its `iptable_rules` method constructs accepts for the configured node IP and `127.0.0.1`, followed by the port 6443 drop. Its post-start routine calls `add_iptables_rules` after application-cluster initialization. The source identifies who owns the rule and its intended purpose. It does not show why the accept rules were absent on December 13, and iptables does not record their creation time.

The first diagnostic inserted an accept for the loopback address:

```sh
sudo iptables -I INPUT 1 -i lo -d 127.0.0.1/32 -p tcp --dport 6443 -j ACCEPT
```

After that change, `sudo k3s kubectl --request-timeout=10s get nodes` returned a node. The node was initially `NotReady` and subsequently reported `Ready=True`. This test demonstrated that the loopback request path was blocked by the prior firewall ordering. It did not establish that every application path was fixed.

The second test used the node IP. Before the second accept, an unauthenticated `curl` request to `https://192.168.0.25:6443/readyz` timed out. The drop counter increased from 62 to 71 over the test interval. Other traffic could also have contributed to that increase. The following local rule was then inserted:

```sh
sudo iptables -I INPUT 1 -i lo -s 192.168.0.25/32 \
  -d 192.168.0.25/32 -p tcp --dport 6443 -j ACCEPT
```

The same request then received HTTP 401. This response established that the API server was reachable at that endpoint and rejected an unauthenticated request. It was not an authenticated Kubernetes readiness result. The explicit loopback interface and source and destination constraints keep the exception limited to locally generated traffic to the node's API address. The general external drop remains in place.

Following the next container retry, Tailscale logged that its node key had not expired, the machine was authorized, and startup was complete. The `tailscale0` interface acquired `100.121.81.46/32`. A laptop-side Tailscale ping succeeded with a direct LAN path. The identity was therefore usable without reauthentication during this recovery.

## Persistent startup configuration

The two active iptables rules are runtime state. To restore them at boot, two enabled TrueNAS `POSTINIT` command tasks were created through `midclt call initshutdownscript.create`. A subsequent `initshutdownscript.query` returned the saved entries.

| Task | Command purpose | Saved state |
|---|---|---|
| ID 1 | Accept local loopback traffic to `127.0.0.1:6443` | Enabled, Post Init |
| ID 2 | Accept local loopback traffic from and to `192.168.0.25` on port 6443 | Enabled, Post Init |

The tasks insert the same rules shown above. This is a workaround for the observed missing internal accepts. TrueNAS middleware already contains logic intended to create its own internal accepts, so this configuration duplicates a portion of that firewall behavior. The source of the missing rules remains unknown. A firewall rebuild after boot could remove the workaround, and the node-address task depends on `192.168.0.25` remaining the correct address. Neither a reboot nor a later firewall rebuild has been tested.

## Verification and operational limits

The following observations were verified during the incident. The TrueNAS VM was running. The local Kubernetes API responded after the rules were inserted. The Kubernetes node became Ready. Tailscale reported successful startup with an authorized existing identity. The laptop reached `truenas-scale` with a Tailscale ping. Both startup tasks were saved and enabled in TrueNAS.

These observations do not establish that a new restic backup completed, that the repository is readable, or that the boot workaround survives a reboot. At the last check, the laptop's restic service still showed the December 13 SSH timeout and the next timer trigger was December 14 at 03:40 EST. The separate OpenEBS node plugin also needs a fresh status check.

The next verification should inspect the current pod states, confirm SSH and repository access, and run or observe a backup to completion. A successful restic snapshot should be recorded with its ID and time. At a suitable maintenance window, a controlled reboot should verify the startup tasks, firewall ordering, local API access, Tailscale connectivity, and backup operation. A separate investigation should determine whether a TrueNAS service restart, firewall rebuild, or another process removed or reordered the middleware's own internal accepts.

## Related material

- [[PROJECT REPORT - Tailscale on TrueNAS - Making Restic Backups Work From Any Network]] documents the original Tailscale application setup and its Kubernetes state secret.
- [[ARTICLE - Crib Backup - From Design to Operational Restic Baseline]] describes the original backup architecture.
- [[PROJECT REPORT - Restic Backup Scope Design - From 1.7T Home to a 247G Recovery Unit]] documents the laptop backup scope.
- `crib-k3s/docs/playbooks/11-recover-jellyfin-truenas-nfs-after-reboot.md` describes the Proxmox and TrueNAS VM relationship for a separate NFS recovery scenario.
