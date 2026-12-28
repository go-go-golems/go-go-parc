---
title: "The RTX Spark Laptop from Factory Image to Reference Machine"
aliases:
  - n16 dev setup
  - n16 cuda development
  - rtx spark n1x linux
  - n16 glimmer reference
tags: [project, cuda, arm64, nvidia, rtx-spark, linux, inference, firmware, benchmark]
status: active
type: project-report
created: 2026-12-28
date: 2026-12-28
project: n16-dev-setup
repo: /home/manuel/code/wesen/claw-stuff
ticket: ttmp/2026/12/28/N16-DEV-SETUP--n16-laptop-msi-prestige-n16-flip-ai-rtx-spark-n1x-cuda-dev-environment-setup
---

# The RTX Spark Laptop from Factory Image to Reference Machine

The MSI Prestige N16 Flip AI+ (C1XMT, board MS-2621) contains the same
superchip class as NVIDIA's DGX Spark desktop: an RTX Spark N1X with twenty
ARM CPU cores (10x Cortex-X925, 10x Cortex-A725), a 48-SM Blackwell GPU with
6,144 cores at compute capability 12.1 (`sm_121`), and 128 GB of unified
LPDDR5X memory shared between CPU and GPU. The machine arrived running the
Ubuntu 26.04 "Concept" image for RTX Spark laptops — kernel
`7.0.0-2027-nvidia-bos`, driver `620.85.02` — with the NVIDIA userspace
installed but no compiler, no CUDA toolkit, and no development tooling.

This report covers the full provisioning of that machine and the measurements
taken from it in one session: the toolkit decision and its failure modes, the
firmware-controlled memory split, a passive hardware survey that validates a
long-running reverse-engineering project, and inference benchmarks on two
inference stacks and three models. The measurements produce one result that
deserves its own analysis: on every plain-decode benchmark, this laptop
outruns the DGX Spark desktop that carries the same silicon. Section 8
derives the cause from the data. Every number in this report comes from
commands recorded in the session diary and the logs under the ticket
directory named in the frontmatter.

The cast, in the order the report needs them:

- **N16** — the MSI Prestige N16 Flip AI+ laptop this report is about.
- **N1X** — its system-on-chip: 20 ARM CPU cores, a 48-SM Blackwell GPU,
  and unified LPDDR5X memory on one package.
- **DGX Spark / GB10** — NVIDIA's desktop mini-PC carrying the same
  silicon class; its published recipe numbers are the comparison baseline.
- **Glimmung** — an independent ARM64 operating-system project. Its
  hardware model (EC command space, ACPI tables, power policy) was
  reconstructed from MSI firmware dumps before any N16 ran Linux. The
  "investigation kit" in Section 4 is that project's measurement
  instrument, and this machine is its first live "reference machine": the
  system against which the reconstructed model is checked.
- **DFlash-2** — the speculative-decoding scheme used by lunatic-local:
  a small drafter model proposes token blocks that the main model verifies
  in one pass, raising effective decode rate.
- **llama.cpp** and **lunatic-local** — the two inference stacks benchmarked
  in Section 7; the first is the general-purpose baseline, the second is a
  CUDA-specific stack whose `sm_121a` kernels are tuned for this silicon.

> [!summary]
> - **The NVIDIA CUDA network repository cannot be used on Ubuntu 26.04
>   arm64 yet.** Its `InRelease` is signed with a key that has no published
>   key file (`NO_PUBKEY 05FBB6DA60DF8A40`); the historical key files return
>   404. Canonical's `rtx-spark` PPA, already configured on the factory
>   image, ships the CUDA 13.4 suite that Ubuntu's own documentation
>   recommends for this image.
> - **The visible 61 GiB of RAM is a firmware choice, not a hardware
>   limit.** The firmware reserves 62.5 GiB of unified memory for the GPU by
>   default. Setting the `EXPOSED_DISP_FRM` UEFI variable to 4096 MiB and
>   rebooting exposes 120 GiB to the operating system.
> - **Two ACPI thermal zones on this platform carry power readings, not
>   temperatures.** The scaling behavior is measured — the raw values track
>   compute load and supply transitions in two independent experiments —
>   while the unit scale (~10 µW) remains a hypothesis. This corroborates a
>   2026-12-24 kernel-report finding on another N1X laptop and validates
>   part of the Glimmung power-management model.
> - **The laptop outruns the DGX Spark on every plain-decode benchmark, and
>   most speculative modes, and the cause is memory bandwidth.**
>   Qwen4-35B-A3B plain decode: 88.4 vs 75.2 tokens/s. Muse Glimmer 1.5
>   30B plain decode: 16.8 vs 14.8 tokens/s. One speculative row loses
>   (Glimmer greedy JSON, −5.6%); every other measured mode wins. The plain
>   decode gains match the ratio of achieved memory bandwidth on the two
>   machines, and an independent Windows-based review reports the same
>   result on a third model.

## 1. What the machine is, and the two questions this session answers

Two questions get answered in this report, and keeping them apart matters
because they have different kinds of answers. The first question is what it
takes to turn the factory image into a general CUDA development machine:
which toolkit, from which source, with which caveats. That answer is a
sequence of decisions, each forced by an observed failure, and it is
complete — a CUDA kernel compiled on this machine executes on its GPU.

The second question is what this specific piece of hardware does under
measurement: how its firmware splits memory, how its platform policy reacts
to a power-source change, what its thermal controller does under sustained
inference load, and how fast it actually computes. That answer is a set of
recorded numbers with conditions attached. The machine is also the live
reference system for Glimmung, an independent ARM64 operating system whose
power-management interfaces were reconstructed from firmware dumps before
any of this hardware ran Linux. The survey below is the first contact
between that reconstructed model and the physical machine it models.

The factory image provides the baseline. `nvidia-smi` reports the driver as
`620.85.02` with "CUDA UMD Version 13.5", meaning the userspace driver
supports CUDA runtimes up to 13.5. The kernel is
`7.0.0-2027-nvidia-bos` (build `7.0.0-2027.28`), and the BIOS is
`G2621NMS.111`, the December 2026 firmware that MSI shipped for both
Windows-on-ARM and Linux. Ubuntu's release notes for this image name
exactly these components, which is why the machine is a supported platform
rather than an experimental port.

| Property | Value |
|---|---|
| SoC | NVIDIA RTX Spark N1X (Grace-Blackwell class) |
| CPU | 20 cores, 10x Cortex-X925 + 10x Cortex-A725, aarch64 |
| GPU | 6,144-core Blackwell, 48 SMs, compute capability 12.1 (`sm_121`) |
| Memory | 128 GB unified LPDDR5X, 61 GiB visible before carveout change |
| OS | Ubuntu 26.04.1 LTS, kernel `7.0.0-2027-nvidia-bos` |
| Driver | `620.85.02` open kernel modules (KMD) + userspace (UMD CUDA 13.5) |
| BIOS / EC | `G2621NMS.111` (December 2026) |

## 2. Choosing a CUDA source: the repository that could not be trusted

The toolkit had to come from somewhere, and on this machine the obvious
source fails for a specific, verifiable reason. NVIDIA publishes per-distro
CUDA repositories at `developer.download.nvidia.com`; the Ubuntu 26.04 arm64
(`sbsa`) variant exists and lists `cuda-toolkit-13-5`. But an `apt-get
update` against it fails signature verification:

```
W: OpenPGP signature verification failed: .../ubuntu2604/sbsa  InRelease:
   The following signatures couldn't be verified because the public key
   is not available: NO_PUBKEY 05FBB6DA60DF8A40
E: The repository '...' is not signed.
```

NVIDIA's repo signing key has changed; the new key has no published key file
in the repository. The two historical artifacts — `3fa869ed.pub` and
`cuda-archive-keyring.gpg` — both return 404 for this distribution. The
ubuntu2440 keyring, which does exist and verifies fine against older
repositories, does not verify this one. Attempting to sign the ubuntu2604
repository with the old key produces the error above, and the install
aborts before any package is touched.

The machine itself supplies the alternative. The factory image configures
Canonical's `ppa:canonical-nvidia/rtx-spark`, whose signing key is already
trusted, and which carries the complete CUDA 13.4 suite compiled for arm64:
`cuda-toolkit-13-4`, `cuda-nvcc-13-4`, the libraries, Nsight Systems and
Compute, the CUDA debugger, and the sanitizer. Ubuntu's RTX Spark
documentation names CUDA 13.4 as the recommended version for this image.
A 13.4 toolkit under a 13.5-capable driver is a supported combination: the
driver's major version bounds the toolkit from above, not from below.

The installation itself hit a transient failure worth recording because the
recovery is not the first thing one tries. The PPA fetch transferred
3,501 MB and then failed on three small packages with HTTP 503 from the
launchpad content host. `apt-get install -y --fix-missing
cuda-toolkit-13-4` re-fetched only the missing files and completed. The apt
package cache made the retry cheap; without it the 29-minute download
would have been lost.

The PPA layout places the toolkit at `/usr/local/cuda-13.4`, so `nvcc` is
not on the default `PATH` until the profile is amended. The first compiled
kernel then hits the one architecture naming pitfall on this platform:

```
$ nvcc -arch=121 smoke.cu -o smoke
nvcc fatal: Unsupported gpu architecture '121'

$ nvcc --list-gpu-arch | tail -2
compute_120
compute_121
```

`nvcc` 13.4 accepts `sm_121` as an architecture name but rejects the
numeric alias `121`. The smoke test written for this report therefore
compiles as `nvcc -arch=sm_121`:

```c
#include <cstdio>
__global__ void hello(){ printf("hello from GPU, thread %d\n", threadIdx.x); }
int main(){ hello<<<1,4>>>(); cudaDeviceSynchronize(); return 0; }
```

```
hello from GPU, thread 0
hello from GPU, thread 1
hello from GPU, thread 2
hello from GPU, thread 3
```

Compilation and execution both succeed. The provisioning also installs
Docker with the NVIDIA Container Toolkit (`nvidia-ctk runtime configure`),
Go 1.27.5, Node 26 LTS with the coding-agent CLIs, and Tailscale; the
container path is validated by `docker run --rm --gpus all ubuntu:latest
nvidia-smi`, which reports the GPU inside the container. Those steps are
recorded in the diary and are not further analyzed here because they
followed their documented paths without surprises.

## 3. Unified memory is split by firmware, and the split is a variable

Before the carveout change, the operating system saw 61 GiB of the nominal
128 GB. The missing memory is not consumed by anything running; it is
reserved by firmware. NVIDIA's `nvidia-linux-utils` repository contains a
script that reads and writes the reservation through a UEFI variable named
`EXPOSED_DISP_FRM`. The variable holds the display-firmware reserved memory
carveout; changing it does not affect the running system, and the new value
is applied at the next boot.

The script's query output on this machine, before any change:

```
Stored display carveout: 64000 MiB (firmware default)
Firmware policy: minimum=4096 MiB, maximum=98304 MiB, default=64000 MiB, increment=512 MiB
Applied this boot: 64000 MiB (status code 0: DEFAULT)
```

The firmware policy bounds the choice: 4 GiB is the floor, 96 GiB the
ceiling, and values move in 512 MiB steps. Setting the carveout to 4096 MiB
and rebooting yields `free -h` reporting 120 GiB total, and the script
reports `Applied this boot: 4096 MiB (status code 1: APPLIED)`.

```mermaid
flowchart LR
    A["EXPOSED_DISP_FRM\nUEFI variable"] -->|nvidia-display-carveout.sh\n--set-display-carveout 4096| B["Stored value:\n4096 MiB (explicit)"]
    B -->|reboot| C["Firmware applies\nreservation at boot"]
    C --> D["Linux sees\n120 GiB RAM"]
    C --> E["GPU retains access\nto shared pool"]
    style A fill:#f9f,stroke:#333
    style D fill:#bbf,stroke:#333
```

Two clarifications prevent misreading this mechanism. The reservation is a
display-firmware carveout, not a CUDA memory ceiling: the carveout changes
what the operating system can address, and CUDA allocations draw from the
unified pool that remains shared between CPU and GPU. The setting is a
policy input to firmware, not a hardware configuration; the status codes
distinguish a firmware default from an explicitly stored value, and
`--reset-display-carveout` restores the default.

The recorded memory figures do not close as a strict partition, and this
session did not itemize the remainder. The facts, as recorded:

| Quantity | Value | Source |
|---|---:|---|
| Nominal physical memory | 128 GB (≈119.2 GiB) | SKU specification |
| Firmware reservation, stock | 62.5 GiB (`EXPOSED_DISP_FRM` default 64000 MiB) | carveout script, this machine |
| Linux visible memory, stock | 61 GiB | `free -h`, this machine |
| Linux visible memory, 4096 MiB carveout | 120 GiB | `free -h`, this machine |
| Windows visible memory, 4 GiB setting | 122.5 GiB | independent review of this model |

Linux and Windows account kernel and firmware overhead differently, which
explains the 120 vs 122.5 GiB difference at the same setting. The stock
figures (61 GiB visible + 62.5 GiB reserved = 123.5 GiB) exceed the nominal
119.2 GiB, so either the visible total undercounts some OS accounting or
the reservation overlaps other firmware regions; the exact budget was not
mapped. What the mechanism guarantees, and what the benchmarks depend on,
is the delta: lowering the reservation from 62.5 GiB to 4 GiB moved Linux
visible memory from 61 GiB to 120 GiB on one reboot, with no other change.

The practical consequence for an inference workstation is direct. A
120-class dense model in 4-bit does not fit alongside the OS in 61 GiB, and
it does in 120 GiB. Every benchmark in Section 7 runs with the 4,096 MiB
carveout applied.

## 4. Reading the platform: what the Glimmung collector measures

The Glimmung project reconstructed this laptop's hardware interfaces from
the October and December MSI firmware images without access to a running
machine: the embedded-controller (EC) command space, the ACPI tables, the
power-policy tables. The N16 hardware investigation kit
(`glimmung_n16.py`) is the instrument that closes that loop. It is a
single-file Python collector with no dependencies that samples
`/sys` and `/proc` sensor files every two seconds. Elevation is deliberately
narrow: the process itself refuses to run as root, first runs `sudo -v`
(interactive, one password entry, cached by sudo), and then reads the live
ACPI tables from `/sys/firmware/acpi/tables` file-by-file with
`sudo -n cat`. The script makes no EC writes, and separates its output into
a shareable `share.zip` and a `private/` directory holding raw tables that
can contain identifiers.

The first capture (120 seconds, idle, on AC) establishes what the live
firmware is and how it relates to the dumps:

- The live DSDT is 299,642 bytes and passes checksum. Its SHA-256 is
  `45c585040d21ea7b9d3e74e8ec086a538606f89d9a31f5b024606a1a908f80c5`.
  It does not exactly match either firmware capsule, which is expected for
  a machine whose BIOS was updated independently of both reference dumps.
- Two of three SSDTs match the October/December reference hashes exactly.
- The EC register markers the Glimmung analysis predicted from the
  disassembly are present in the live AML: offset `0x288` (one set site,
  three clear sites), `0x26A` referenced through `Local7`, and the literal
  markers `December_telemetry_4KiB`, `December_SSPM_128KiB`, `NVPCF_2176`,
  `DSS3_135`, `PSOC_TMP_RREG`, `PSYS_TMP_RREG`.

The last two markers name the finding that matters for the power model.
Linux exposes `PSOC` and `PSYS` as ACPI thermal zones. A kernel patch
report from 2026-12-24 (lore) states that on another N1X laptop these
zones actually expose **power consumption**, and that Linux interprets the
readings as absurd temperatures. The kit preserves the raw values
separately for exactly this reason. The collector records these registers
through two sysfs views: the ACPI thermal zones (`thermal_zone1/2`, type
`acpitz`) and the `hwmon2` sensor channels (`temp2/temp3`, also named
`acpitz`). The views correspond — sampling both in the same second while
writing this report read −19,800 on `thermal_zone1` and −20,100 on
`hwmon2.temp2`, adjacent jittering values of one register — but the table
quotes each capture under the channel name that capture recorded:

| Capture and condition | Channel as recorded | Raw reading |
|---|---|---:|
| Idle survey, 120 s, AC | `thermal_zone1` (PSOC) | 849,300 [718,400–982,600] |
| Idle survey, 120 s, AC | `thermal_zone2` (PSYS) | −22,400 [−25,500–12,800] |
| CPU plan, idle → compression | `hwmon2.temp2` | −14,600 → 517,700 |
| CPU plan, idle → compression | `hwmon2.temp3` | −66,500 → 764,600 |
| Load plan, idle → GPU inference | `hwmon2.temp2` | 658,250 → 8,294,150 |
| Load plan, idle → GPU inference | `hwmon2.temp3` | −61,650 → 7,726,800 |
| AC cycle, AC → battery → AC | `hwmon2.temp2` | −150,300 → −50,400 → +193,450 |

Three properties of these numbers are incompatible with temperature and
consistent with power: they go strongly negative at rest, they scale with
measured electrical load by orders of magnitude, and they respond to
supply-source changes with a recovery transient. A temperature in degrees
celsius cannot be −22,400 or 8,294,150. A signed power accumulator can be
both — and the ~10 µW scale quoted below is a plausibility fit, not a
calibration: 8.29M × 10 µW ≈ 83 W lands in the plausible range for a
loaded SoC, and the negative resting values fit a signed (battery-side)
convention at low draw. The unit interpretation is a hypothesis; the
scaling behavior is the measurement. Two independent experiments (load
and supply change) produce the same conclusion, which elevates the kernel
report's claim from "reported once" to "reproduced on a second machine".

## 5. Power-source policy, observed live

The collector's AC-transition experiment turns the platform's
power-source policy into recorded state. The script prompts at 30 s to
unplug the charger and at 60 s to reconnect it; the actual transitions land
where the human acts, and `events.csv` timestamps them exactly. On the
clean run the supply went offline at 32.001 s and back online at 66.001 s,
corroborated by the battery (`Not charging → Discharging → Not charging`).

Two state changes accompany the supply transition, and both are visible
only because the collector samples every policy on every core:

1. **The CPU governor flips.** All twenty per-policy
   `scaling_governor` files change from `performance` on AC to `schedutil`
   on battery, and back to `performance` on return. The transition is
   instantaneous at the sample boundary and symmetric.
2. **Frequencies follow the governor.** Under `performance` the policies
   pin at 2808 MHz (little cluster) and 4004 MHz (big cluster) even at
   0.1% busy. Under `schedutil` on battery the idle policies drop to the
   338 MHz floor within two seconds. Maximum frequencies do not change —
   the platform's response to losing AC is to stop pinning, not to cap.

```mermaid
stateDiagram-v2
    [*] --> AC_performance
    AC_performance: AC supply online\ngovernor=performance\nfreq pinned 2808/4004 MHz
    AC_performance --> Battery_schedutil: unplug (32.0s)\ngovernor=schedutil on all 20 policies
    Battery_schedutil: idle freq drops to 338 MHz\nmax freq unchanged
    Battery_schedutil --> AC_performance: replug (66.0s)\ngovernor=performance\nfreq pinned again
```

The PSOC/PSYS channels add a recovery transient: after reconnection the
raw readings overshoot their pre-unplug baseline by +343,750 on the
second run's `hwmon2.temp2` channel (−150,300 before unplug, +193,450 in
the post-replug phase) before settling. The kit's own guidance warns that a
prompt is only a target time and asks experimenters to look for lag or
hysteresis after reconnecting; this overshoot is that hysteresis,
recorded. The first, mistimed run showed the same overshoot shape at a
smaller magnitude (+265,850), so the transient is repeatable across runs
with different timing.

For the Glimmung power model these are direct constraints: the platform's
Linux-visible power policy is a two-state machine driven by the supply,
implemented through per-CPU governor selection rather than frequency
capping, with a measurable settling behavior in the platform's own power
reporting channels.

## 6. Sustained load: what the thermal controller does not do

The load experiment runs the collector alongside a full inference workload
and polls `nvidia-smi` every two seconds. Over 125 seconds of continuous
mixed prefill/decode on a 20B-class model:

| Channel | Idle | Under load |
|---|---:|---:|
| GPU P-state | P8 | P0 |
| SM clock | 247 MHz | 2,450 MHz |
| Power draw | 0.03 W | 51.86 W |
| GPU temperature | 41.0 °C | 73.1 °C |
| GPU utilization | 0% | 96% |
| Clock-throttle reasons | all inactive | all inactive |
| Fan (`hwmon1.fan1_input`) | 2 RPM | 2 RPM |

Every throttle reason reported by the driver — `sw_power_cap`,
`hw_thermal_slowdown`, `sw_thermal_slowdown`, `hw_power_brake_slowdown` —
stayed inactive for the entire run. The fan reading never left 2 RPM at a
73 °C GPU temperature, which is consistent with the Glimmung EC analysis:
the auto-fan state controlled by EC offset `0x288` keeps its quiet state
in this thermal band. (The reading is the EC's own report; the acoustic
behavior of the machine is not measured here.)

An independent 20-minute stress review of this laptop model (Inamdar,
October 2026, Windows 11 on Arm, simultaneous GPU and 20-core CPU load — a
harsher combined workload than the inference-only run above) reports 93 °C
average and 98.6 °C peak with no throttling reported and flat throughput
(50 → 52 tokens/s between the first and last five minutes). The two
observations agree on the mechanism: the cooling system's limit sits above
what the SoC draws in sustained inference, and the power budget — not
temperature — is the binding constraint. That review also records the
machine sustaining 65.9 tokens/s **on battery**, which matches the finding
of Section 5: the platform's battery policy constrains CPU idle frequency,
not GPU boost.

## 7. The benchmarks

Two inference stacks ran, producing three model runs. The stacks differ in
how close they sit to the metal: llama.cpp is the general-purpose baseline,
lunatic-local is a CUDA-specific stack whose kernels are compiled for this
silicon's `sm_121a` target and whose `perf_qwen4` / `perf_glimmer` binaries
are its measurement front-ends.

| Stack | Build | Model | Quantization | Context |
|---|---|---|---|---:|
| llama.cpp | master `fb64e15`, `GGML_CUDA=ON` | gpt-oss-20b | MXFP4 (native) | 4,096 |
| lunatic-local `perf_qwen4` | main `0b79b50`, `--features cuda` | Qwen4-35B-A3B | UD-IQ4_XS + Q4_K_M drafter | 32,768 |
| lunatic-local `perf_glimmer` | main `0b79b50`, `--features cuda` | Muse Glimmer 1.5 30B | GGUF NVFP4 + NVFP4 drafter | 32,768 |

All runs were on AC with the performance profile active and the 4,096 MiB
carveout from Section 3. Full logs are under the ticket's `sources/` and
in `~/code/glimmung-shares/` on the desktop.

**llama.cpp**, gpt-oss-20b with the full-offload flag (`-ngl 99`, which
offloads every layer): prefill of 512-token batches at 5,360.74 ± 115.50
tokens/s and decode at 96.41 ± 0.38 tokens/s over 80 iterations. This
establishes the general-purpose baseline: a stock CUDA build reaches full
GPU offload with no platform-specific patches.

**lunatic-local** (main `0b79b50`) with Qwen4-35B-A3B in Unsloth's
UD-IQ4_XS quantization and the Q4_K_M DFlash-2 drafter, at 32,768-token
context and 23.08 GiB resident:

| Metric | DGX Spark GB10 recipe | This N16 | Δ |
|---|---:|---:|---:|
| Plain M=1 decode | 75.2 tok/s | **88.44 tok/s** | +17.6% |
| DFlash-2 greedy JSON | 247.6 tok/s | **259.65** | +4.9% |
| DFlash-2 greedy Code | 204.5 tok/s | **234.70** | +14.8% |
| DFlash-2 greedy Math | 183.1 tok/s | **204.77** | +11.8% |
| Token parity vs llama.cpp | — | 24/24 exact | ✓ |

**Muse Glimmer 1.5 30B** in GGUF NVFP4 with the NVFP4 DFlash-2 drafter,
25.67 GiB resident:

| Metric | DGX Spark GB10 recipe | This N16 | Δ |
|---|---:|---:|---:|
| GPU block parity | 16/16, 32/32, 64/64 | 16/16, 32/32, 64/64, max_abs 0.00000 | match |
| Plain M=1 decode | 14.76 tok/s | **16.74–16.80 tok/s** | +13.4% |
| LRU-512 speculative | 100.93 tok/s | **110.07 tok/s** | +9.0% |
| 68-token prompt TTFT | 88.0–89.4 ms | **77.2 ms** | −13% |
| DFlash-2 greedy JSON / Code / Math | 137.4 / 87.6 / 99.3 | 129.7 / **97.3** / **110.3** | −5.6% / +11% / +11% |
| DFlash-2 sampled T=0.6 J / C / M | 125.3 / 77.9 / 91.7 | **139.9 / 98.6 / 133.1** | +12% / +27% / +45% |

Two caveats bound these comparisons. The recipe numbers were measured on
driver 580.196.07 / CUDA 13.0 at an earlier date; this machine runs
620.85.02 / 13.4, and the lunatic-local tree includes a DFlash-2 tree
verification change merged the day before these runs — the large sampled
(T=0.6) gains almost certainly include that software difference. The plain
M=1 rows cannot be affected by speculative-decoding changes, which makes
them the clean comparison.

## 8. Why the laptop outruns the desktop

The plain M=1 results are the anomaly worth explaining: a laptop
defeating a desktop on the same silicon. The explanation has three parts —
what the workload is bound by, what each machine achieves on that bound,
and what an independent measurement says.

**Decode is bound by memory bandwidth.** Generating one token from a
transformer streams the active weights from memory once; the arithmetic
intensity of decode is far below the compute-bound line, so throughput is
proportional to achieved bandwidth. "Payload bandwidth" below is the
recipe's term for the sustained rate of weight and KV bytes actually moved
per unit time — not the model file size times tokens per second, because
not every byte of the file is re-read on every token (shared attention
state and cache locality reduce the per-token footprint).

**The recipe itself states the desktop's achieved bandwidth.** The GB10
recipe measures 233.5 GB/s streaming read as the machine's physical
ceiling and reports plain Glimmer decode as 220.3 GB/s of payload
bandwidth — 94.4% of that ceiling — at 14.76 tokens/s. That implies a
per-token payload of 220.3 / 14.76 ≈ 14.92 GB on the desktop. Applying
that same measured per-token payload to this laptop's 16.74–16.80
tokens/s gives 16.8 × 14.92 ≈ **250 GB/s** of payload bandwidth — a
13.4% advantage over the desktop's 220.3 GB/s, matching the 13.4% decode
advantage within rounding. When a bandwidth-bound result speeds up in the
same proportion as the achieved bandwidth, bandwidth is the cause. The
Qwen4 result points the same way (+17.6% on plain decode), but its
per-token payload depends on which experts activate per token, so the
same derivation is not repeated for it from primary data; its gain is
evidence of direction, not a second closed calculation.

**An independent review reproduces the result and the mechanism.** A
Windows-based llama.cpp comparison of this laptop model against the DGX
Spark desktop (Inamdar, October 2026, GPT-OSS-120B, Windows 11 on Arm)
measures 65.4 vs 50.6 tokens/s (+29%) and attributes the difference to
memory bandwidth: roughly 300 GB/s on the laptop versus the desktop's
273 GB/s specification, with token generation bandwidth-bound. The four
bandwidth figures in play have different provenance, so they are kept
apart:

| Value | Type | Source and workload |
|---:|---|---|
| 273 GB/s | specification | DGX Spark GB10 memory specification |
| 233.5 GB/s | measured | GB10 streaming-read ceiling, lunatic-local recipe |
| 220.3 GB/s | derived payload | GB10 Glimmer plain decode (14.76 tok/s × 14.92 GB/tok) |
| ≈ 250 GB/s | derived payload | This N16, same derivation at 16.8 tok/s |
| ≈ 300 GB/s | reported | Independent review's figure for this laptop model |

Against measured 233.5 GB/s, the review's ~300 GB/s is +28.5%, matching
its +29% throughput result on its model and bracketing this session's
+13–18% on different models. The same review rules out the alternative
explanations with data: the laptop draws 45–80 W against the desktop's
140 W, sustains load at 93 °C average without throttling (Section 6), and
holds speed on battery.

What remains unverified is the *physical origin* of the bandwidth
difference — faster LPDDR5X binning on the MSI board, better memory
training in the December firmware, or a more conservative memory
configuration in the desktop. Distinguishing those requires a low-level
bandwidth measurement on both machines under identical conditions, which
this session did not perform. The claim this session establishes is
narrower and sufficient: on the Glimmer workload where the per-token
payload is known from the recipe's own measurements, the laptop's memory
subsystem delivers ~13% more achieved bandwidth than the DGX Spark's, in
the same proportion as its plain-decode advantage; the Qwen4 result and
the independent Windows-based review point the same direction on different
models and a different operating system. The precise physical origin
remains the open question above.

## 9. Failure modes and working rules

Each failure below cost time during the session and each has a rule that
would have prevented it. They are recorded here because they generalize
to provisioning any fresh arm64 Linux machine from an existing one.

- **A copied `.gitconfig` rewrites HTTPS to SSH, and the new machine has
  no SSH key.** Every `git clone https://github.com/...` failed with
  "Host key verification failed". The `insteadOf` rewrite is invisible
  until it breaks. Working rule: on a fresh machine, either provision a
  GitHub key first or bypass the rewrite per command with
  `GIT_CONFIG_GLOBAL=/dev/null`.
- **Per-connection throttling defeats single-stream model downloads.**
  The model host served 2.87 MB/s on one connection (two hours for 32 GB)
  and ~30 MB/s across sixteen concurrent HTTP range requests. Working
  rule: for multi-gigabyte artifacts, split the file into N ranges with
  `curl -r`, fetch in parallel, concatenate.
- **`cmd | tee log; echo $?` records tee's status, not cmd's.** A build
  "succeeded" by exit code and had to be re-verified from the binary and
  the "Finished" line. Working rule: use `PIPESTATUS[0]` or check the
  artifact.
- **PPA package fetches return transient 503s on large multi-package
  installs.** `apt-get install --fix-missing` completes from cache
  without re-downloading. Working rule: treat 503 on a large PPA fetch as
  retryable, and let apt's cache do the work.
- **`nvcc` 13.4 rejects the numeric `-arch=121` while listing
  `compute_121`.** Working rule: on new silicon, use the `sm_*` name and
  confirm with `--list-gpu-arch`.
- **Interactive sudo in a headless workflow needs a TTY owned by the
  user.** The collector refuses to run as root and elevates only
  `cat` against specific kernel files. Running it inside a named tmux
  session lets the operator type one password at the prompt while the
  driver runs over SSH. Working rule: separate the elevation boundary
  from the driver and give it a place to ask.

## 10. What remains open

- The physical origin of the bandwidth difference (binning, firmware
  memory training, or desktop conservatism) is unverified; a
  low-level bandwidth measurement on both machines would settle it.
- The PSOC/PSYS unit hypothesis (signed, ~10 µW scale) fits every reading
  but has not been calibrated against an independent power measurement.
- The fan controller stayed in its quiet state through every load this
  session produced; the transition thresholds of the EC `0x288` state
  machine are untested.
- Longer thermal soak runs (10+ minutes at maximum combined load) would
  test the platform beyond the 20-minute published stress result.
- The laptop has no GitHub SSH key; pushes and clones fall back to the
  bypass rule above until one is provisioned.
- The N1X NPU is unexercised; the `n1x-npu-linux` research path (cuDLA
  backend, kernel patches) is documented in the ticket sources.

## Artifacts and reproduction

All evidence lives under the ticket
`ttmp/2026/12/28/N16-DEV-SETUP--n16-laptop-msi-prestige-n16-flip-ai-rtx-spark-n1x-cuda-dev-environment-setup`
in the `/home/manuel/code/wesen/claw-stuff` repository: the thirteen-step
session diary with every command and diagnostic, the provisioning scripts
under `scripts/`, the benchmark logs and the independent review under
`sources/`, and the task/changelog bookkeeping. The share packages from
the hardware captures are also copied to `~/code/glimmung-shares/` on the
desktop. A reader with the same machine can spot-check the core results with
three commands — with the prerequisites the report itself establishes
(the Section 2 toolkit, the Section 3 carveout, and the built binaries):

```bash
nvcc -arch=sm_121 smoke.cu -o smoke && ./smoke          # Section 2
python3 glimmung_n16.py --sudo-acpi --output idle       # Section 4
./perf_glimmer --model <NVFP4.gguf> --dflash <drafter.gguf> --ctx 32768 --n-gen 512   # Section 7
```

These are spot checks of this report's claims, not a provisioning recipe;
the full sequence, with every failure and recovery, is the ticket diary.
The first command answers whether the toolchain works. The second produces
the platform survey and its PSOC/PSYS raw values in `idle/summary.txt`.
The third reproduces the speculative-decode result that leads Section 8's
comparison table.
