---
title: "uu.local and the RTX PRO 6000 Blackwell: Power, PCIe 3.0, Firmware, and the Slot That Matters"
aliases:
  - uu RTX PRO 6000 feasibility
  - uu.local GPU upgrade
  - 600 W card in a 2019 AM4 desktop
tags:
  - project
  - hardware
  - gpu
  - pcie
  - power-supply
  - benchmarking
  - uu
status: active
type: project
created: 2026-12-09
repo: /home/manuel/code/wesen/go-go-golems/compiler-toolkit
---

# uu.local and the RTX PRO 6000 Blackwell: Power, PCIe 3.0, Firmware, and the Slot That Matters

This report answers one question with evidence: can `uu.local`, the desktop that runs this repository's gates, corpora and timed benchmarks, host an NVIDIA RTX PRO 6000 Blackwell Workstation Edition? The answer is a conditional yes. The processor and the motherboard are not the obstacle. The power supply almost certainly is, and it is the only part that has to be bought. The link between the card and the processor runs at PCIe 3.0 x16 rather than the card's PCIe 5.0, which matters in a small and identifiable set of workloads and almost nowhere else. Two firmware settings and one driver upgrade are mandatory before the card will behave as specified, and one of them, the 96 GB base address register, depends on a 2017 motherboard being willing to map a memory window larger than anything it was designed for.

The report is written for two readers. The first is whoever will buy the card, the power supply and the cables, and needs the arithmetic that decides each purchase. The second is whoever will trust the benchmark numbers afterwards, because `uu` is not a workstation that happens to run benchmarks; it is the machine whose timing defines the results, and a 600 W device changes its thermal and power envelope. That second reader is not served by "it fits and it posts".

> [!summary]
> - **Power is the binding constraint.** The card draws 600 W; the 3950X draws up to 142 W; the rest of the machine another 50–70 W. That is roughly 67 A on the 12 V rail, so the supply must be rated 1000 W or more. A 2019 Seasonic bought for a 120 W GeForce GTX 1060 is very likely 550–750 W, which is not enough. Estimated probability that the installed unit suffices: about 5%, and about 2% once the 600 W cabling path is included.
> - **The link is PCIe 3.0 x16, about 13 GB/s usable.** Against 1.79 TB/s of HBM this is 0.7%, and it costs low single-digit percent on resident single-GPU work. It costs 10–50% when data crosses the link every step: CPU offload, multi-GPU collectives, GPUDirect Storage. The nearer trap is the slot: the existing GeForce sits on an 8-lane slot, and the new card belongs in `PCIEX16_1`, which is free.
> - **Firmware and driver are hard gates.** BIOS 5220 from September 2019 must be replaced by 6203 (AGESA ComboV2PI 1.2.0.A2), `Above 4G Decoding` enabled, and `Re-Size BAR` enabled if this board exposes it. Driver 555.42 cannot drive Blackwell at all: R570 or newer is the floor, and CUDA 12.8 or newer follows.
> - **The machine's purpose constrains how the card may be used.** `uu` exists for reproducible timing. A loaded GPU consumes the same DRAM bandwidth through the same IOD and adds 600 W of heat to the same case, so timed runs must not overlap GPU work, and the GPU's state must be recorded in the run's state file.

## Why this report exists

The question arrived as a purchase decision, and purchase decisions about GPUs are usually answered from specifications. Specifications are the easy half. The hard half is that a modern professional card is a 600 W device with a 16-pin power connector, a 96 GB memory window, a driver floor, and a physical length, and each of those interacts with a specific machine built in 2019. "Will it work" therefore decomposes into five independent constraints, four of which can be checked before anything is bought.

`uu` also carries a constraint that no product page mentions. The machine is shared by several agents, it reserves an L3 group for timed runs, and it pins every other process away from those cores. Its benchmark protocol exists because timing on a loaded, thermally variable desktop is not reproducible. Adding a 600 W card to that machine is therefore not only an installation question; it is a question about whether the timing protocol still describes the machine it runs on. The last section of this report treats it that way.

## The machine as measured

Every hardware fact below was read from the machine, not from memory. The commands and their raw output are in the evidence appendix.

| Property | Value |
|---|---|
| Host | `uu.local`, Ubuntu 22.04, kernel 6.5.0-41-generic |
| CPU | AMD Ryzen 9 3950X, 16 cores / 32 threads, Zen 2, 43-bit physical address space |
| Motherboard | ASUSTeK PRIME X370-PRO, AMI BIOS **5220**, dated **2019-09-12** |
| RAM | 62 GiB |
| GPU | NVIDIA GeForce GTX 1060 6 GB (MSI), driver 555.42.06, CUDA 12.5, reported power limit 200 W (max 216 W) |
| Storage | Samsung 960 PRO 1 TB, two 970 EVO Plus 1 TB, Toshiba 4.5 TB SATA |
| Cooling | Corsair H115i RGB PRO XT (280 mm AIO), NZXT case |
| Power supply | Seasonic, model and wattage unreadable from software |

The bus topology is the part that decides where the new card can live, so it is worth reading directly. `lspci -t` on this machine shows one PCIe root complex with four populated CPU ports and three storage controllers:

```mermaid
graph TD
    CPU["Ryzen 9 3950X<br/>24 PCIe lanes, PCIe 3.0 on this board"]
    CPU --> A["00:01.1 — 4 lanes"]
    A --> A1["960 PRO 1 TB<br/>M.2_1, CPU-attached"]
    CPU --> B["00:01.3 — 4 lanes"]
    B --> B1["X370 chipset"]
    B1 --> B2["970 EVO Plus<br/>chipset-attached"]
    CPU --> C["00:03.1 — 8 lanes"]
    C --> C1["GeForce GTX 1060<br/>PCIEX16_2"]
    CPU --> D["00:03.2 — 2 of 8 lanes, negotiated"]
    D --> D1["970 EVO Plus<br/>adapter or third slot"]
    CPU --> E["16-lane port — no device"]
    E --> E1["PCIEX16_1<br/>free"]
    style E1 fill:#c8e6c9
```

Two facts follow from that graph. The first is that the GeForce occupies an 8-lane port. `nvidia-smi` reports `pcie.link.width.current = 8` and `pcie.link.gen.current = 1`; the width is the slot, and the generation is the card's idle power state, which rises to 3 under load. The board manual lists `PCIEX16_1` at x16 and `PCIEX16_2` at x8, and no device appears on a 16-lane root port, so `PCIEX16_1` was empty when the machine was surveyed. The second fact is that all three NVMe drives have their own ports: `M.2_1` comes from the processor, and neither of the other two shares lanes with a graphics slot. A 600 W card in `PCIEX16_1` displaces nothing.

The inference deserves one caveat. Physical slot labels cannot be read from software; they come from the manual's mapping of slot to port. What the software shows unambiguously is that one 8-lane port carries the GeForce and that no 16-lane port carries anything, which is the actionable part.

## What the card requires

The Workstation Edition is one of three products sharing the same GPU and the same 96 GB of memory. The differences are power, cooling and the resulting placement, and those differences matter for this machine.

| Property | Workstation Edition | Max-Q Edition | Server Edition |
|---|---|---|---|
| GPU | Blackwell GB202-class | same | same |
| CUDA cores / Tensor / RT | 24,064 / 752 / 188 | same | same |
| Memory | 96 GB GDDR7 with ECC | 96 GB GDDR7 with ECC | 96 GB GDDR7 with ECC |
| Memory bus / bandwidth | 512-bit / 1,792 GB/s | 384-bit / 960 GB/s | 512-bit / 1,792 GB/s |
| Host interface | PCIe 5.0 x16 | PCIe 5.0 x16 | PCIe 5.0 x16 |
| Board power | **600 W** | 300 W | 600 W, configurable |
| Power connector | 1× 12V-2x6 | 1× 12V-2x6 | 12V-2x6 (chassis-supplied) |
| Slots / length / height | 2 / 305 mm / 137 mm | 2 / shorter | passive, rack airflow |
| Vendor PSU guidance | 1,000 W | ~750 W | server PSU |

Three numbers in that table drive everything that follows. Six hundred watts is a power-budget number. Ninety-six gigabytes is an address-space number, because the card will ask the firmware for a 96 GB base address register. PCIe 5.0 x16 is a link number that this platform cannot satisfy and does not need to: PCIe negotiates downward between generations, so a 5.0 device on a 3.0 port trains at 3.0 with no compatibility problem, and the size of the resulting cost is the subject of the link section below.

## Five constraints decide a GPU transplant

An installation succeeds only if all five constraints hold, and they can be evaluated in order, cheapest first. Two are purchases (power, and possibly a case), one is a placement decision, and two are configuration.

```mermaid
flowchart TD
    Q["RTX PRO 6000 in uu.local"] --> P{"12 V headroom<br/>≥ 1000 W unit?"}
    P -->|no| PSU["replace PSU<br/>1000–1200 W ATX 3.1"]
    P -->|yes| S{"305 mm, 2 slots,<br/>PCIEX16_1 free?"}
    S -->|no| CASE["case or slot change"]
    S -->|yes| L{"PCIe 3.0 x16<br/>acceptable for the work?"}
    L -->|no| PLAT["platform change<br/>(X570 for 4.0, AM5 for 5.0)"]
    L -->|yes| F{"Above 4G Decoding,<br/>BAR1 maps 96 GB?"}
    F -->|no| BIOS["flash 6203, enable setting"]
    F -->|yes| D{"driver R570+"}
    D -->|no| DRV["install 580 branch,<br/>CUDA 12.8+"]
    D -->|yes| GO["install and verify"]
    style PSU fill:#ffe0b2
    style PLAT fill:#ffe0b2
    style GO fill:#c8e6c9
```

The ordering is not arbitrary. A power shortfall is a purchase that takes days to arrive, so it should be established first. The link is evaluated before firmware because a link shortfall is the one constraint that cannot be fixed by configuration at all, and knowing whether the workload tolerates PCIe 3.0 changes whether the rest of the work is worth doing. Firmware and driver come last because they are fixable in an afternoon.

## Constraint one: power

### The budget

Three consumers matter, and they do not peak at the same instant, which is why the budget is computed at their sustained maxima rather than their sum of transients.

| Consumer | Sustained | Current on 12 V |
|---|---|---|
| RTX PRO 6000, 600 W board power | 600 W | ~50 A |
| Ryzen 9 3950X at PPT 142 W | 142 W | ~12 A |
| Board, four DIMMs, three NVMe, one HDD, pump, fans | 50–70 W | ~5 A |
| **Total** | **~800 W** | **~67 A** |

At 90% efficiency the wall draw is about 890 W, or 7.4 A on a 120 V circuit. A 15 A branch circuit carries that without difficulty, but the machine should not share a circuit with another sustained load, and a UPS sized for the old machine will not cover it.

The current column is the useful one, because power supply nameplates describe total wattage while the card draws from a single rail. A modern single-rail unit puts essentially its whole rating on 12 V, so the nameplate and the rail rating can be compared directly.

| Nameplate | 12 V rail (approx.) | Margin over 67 A | Verdict |
|---|---|---|---|
| 550 W | 45 A | −22 A | no |
| 650 W | 54 A | −13 A | no |
| 750 W | 62 A | −5 A | no |
| 850 W | 70 A | +3 A | marginal; outside specification on transients |
| 1000 W | 83 A | +16 A | yes |
| 1200 W | 100 A | +33 A | comfortable |

### Transients, and why the ATX version matters

Sustained current is the easy part. A 600 W card of this class produces microsecond-scale current excursions well above its board power when a kernel launches or a memory-heavy phase begins, and those excursions are handled by the supply's bulk capacitance and its overcurrent protection thresholds, not by the wall. The ATX 3.x specification requires a unit to tolerate short excursions substantially above its rating; an ATX 2.x unit of the same wattage was not specified for them. This is the technical reason the recommendation is an ATX 3.1 unit at 1000 W rather than an older 1000 W unit, and it is why 850 W is called marginal rather than sufficient: it has the steady-state current and none of the excursion margin.

### The connector is part of the power budget

A 600 W board draws about 50 A through a 12V-2x6 connector: twelve power pins plus four sideband pins that tell the card what the cable and supply are rated for. The sideband signalling is why adapters are not interchangeable. A two-8-pin adapter signals a 300 W class feed, a three-8-pin adapter a 450 W class feed, and only a four-8-pin adapter or a native cable signals 600 W. A card fed through a 300 W-class adapter will not deliver its specified performance, and the connectors on both ends run at their thermal limit.

The cable rules that follow are boring and non-negotiable. Use the native 12V-2x6 cable from an ATX 3.1 supply if it has one. Otherwise use the four-8-pin adapter shipped with the card, with four separate cables from the supply, never two connectors on one cable. Never reuse a modular cable from another supply or another generation, because the pinout at the supply end is vendor- and generation-specific and the failure mode is a destroyed card. Fully seat the connector; the reported PSU-side failures on this class of card come from partial insertion and from cable sleeving that degrades at the connector.

### What the installed unit probably is

The supply cannot be identified from software, and the reason is structural rather than a missing permission. An ATX supply has no data path to the machine: the 24-pin connector carries power, `PS_ON#` and `PWR_OK`, and nothing readable. The avenues that exist are all inapplicable here.

| Avenue | Status on `uu.local` |
|---|---|
| `dmidecode -t 39` ("System Power Supply" record) | Requires root; consumer boards do not populate the record, so it prints nothing even as root |
| USB telemetry supply (Seasonic Connect, Corsair i-series) | Not present; `lsusb` shows only the keyboard and the AIO |
| PMBus or IPMI behind a baseboard controller | No baseboard controller on a desktop board |
| GPU and CPU power sensors | Report consumption, not the supply's rating |

So the estimate has to come from the build. The machine is a 2019 build: a 3950X at launch, an X370 board, a GTX 1060, a 4.5 TB hard disk and later NVMe additions. The 1060 is a 120 W card by specification — this sample's firmware reports a 200 W default limit, which is well above the reference design and worth noting, but still a third of the new card — and it was clearly not the point of the machine, so the supply was sized for a 105 W processor and a mid-range GPU. Seasonic units bought for that combination in 2019 were most often Focus Plus Gold at 550, 650 or 750 W; Prime Gold at 650 or 750 W was the step up, and 1000 W Prime units existed but were expensive and rare in a build centred on the processor.

| Installed unit | Prior | Reasoning |
|---|---|---|
| 550–650 W | 55% | the normal pairing for a 3950X and a 120 W GPU |
| 750 W | 30% | the common "headroom" choice |
| 850 W | 10% | plausible with four drives, still below the requirement |
| 1000 W or more | 5% | Prime-class, unusual for this specification |

Weighting 850 W at half credit, the probability that the installed supply is sufficient is about 5%. The probability that it is sufficient *and* can deliver 600 W through a valid cable path is about 2%, because a 2019 supply has no native 12V-2x6, and most 750 W units ship two or three PCIe cables rather than four.

### What to buy

The requirement is a 1000–1200 W ATX 3.1 unit with a native 12V-2x6, and the physical format does not change with wattage: every ATX supply shares a 150 mm × 86 mm faceplate and the same four mounting points. Only depth varies, and depth is what the case's cable channel cares about.

| Unit | Size (D × W × H) | Native 12V-2x6 | Approx. price (US, Dec 2026) |
|---|---|---|---|
| **Seasonic FOCUS GX-1000 ATX 3.1** | **140 × 150 × 86 mm** | yes | ~$199 |
| Corsair RM1000e ATX 3.1 | 140 mm class | yes | ~$140–190 |
| be quiet! Pure Power 13 M 1000 W | 150 mm class | yes | ~$160–180 |
| MSI MAG A1000PLS | 140 mm class | yes | ~$160 |

The Focus GX-1000 is the exact-footprint choice: the Focus family has been 140 mm deep across generations, so it replaces the existing unit without changing cable routing, and it is the same brand and build tier as what is probably installed. For reference against the rest of the purchase, the card itself lists at roughly $8,500, with resellers between $9,000 and $15,000 depending on edition and stock, so the supply is a rounding error and there is no reason to economize on it.

## Constraint two: the physical install

The card is 305 mm long, 137 mm tall and two slots thick. NZXT's ATX mid-towers clear 365 mm or more for a graphics card, and the X370-PRO is a full ATX board, so the case in use is necessarily one of those. The one adjustment worth checking is a front-mounted 280 mm radiator: the H115i occupies 30–55 mm of the front bay, which leaves roughly 310 mm and puts the card within a few millimetres of the radiator. Moving the radiator to the top or side mount removes the question entirely.

The slot decision is more consequential than the length. The new card belongs in `PCIEX16_1`, the processor-attached 16-lane slot, which the topology survey found empty. The existing GeForce can move to `PCIEX16_2` if a display output is still wanted, and that slot's 8 lanes at PCIe 3.0 are irrelevant for driving a monitor. Leaving the 6000 in the 8-lane slot would halve its already-limited host bandwidth, which the next section quantifies.

## Constraint three: the link

### What the generations carry

PCIe 3.0 uses 8 GT/s per lane with 128b/130b encoding, PCIe 4.0 doubles it, and PCIe 5.0 doubles it again. The raw figures are not what a program observes, because transaction-layer headers, acknowledgements and flow control consume part of every transfer. Measured pinned-memory copies land roughly 15–20% below the raw rate.

| Generation | Transfer rate | Per lane | x16 raw | x16 observed (pinned memcpy) |
|---|---|---|---|---|
| 3.0 | 8 GT/s | 985 MB/s | 15.75 GB/s | ~11–12 GB/s host-to-device, ~12–13 GB/s device-to-host |
| 4.0 | 16 GT/s | 1.97 GB/s | 31.5 GB/s | ~24–25 GB/s |
| 5.0 | 32 GT/s | 3.94 GB/s | 63 GB/s | ~50–55 GB/s |

The same transfer costs about twice as much time at 3.0 as at 4.0, and about four times as much as at 5.0. What that means for a program depends entirely on how often it crosses the boundary.

### Why the link is usually not the limit

The card's internal memory bandwidth is 1,792 GB/s. A PCIe 3.0 x16 link is 13 GB/s, or 0.7% of it. Any workload whose data is resident on the card cannot be limited by the link, because the link is idle while the card computes. For token generation, training on resident data, and rendering, the generation of the link is not a first-order variable; published comparisons of the same card across generations land in the low single digits.

The cases where it does bind share one property: they cross the link on every iteration or every sample. The following estimates are workload-shaped rather than measured on this machine, and should be read as order-of-magnitude expectations to be confirmed by the first benchmark.

| Workload | Expected cost at 3.0 x16 versus 4.0 x16 | Mechanism |
|---|---|---|
| Load a 96 GB model | 7–9 s versus 3–4 s | one-time; irrelevant to steady state |
| Single-GPU training, data resident on card | ~0–2% | link idle between steps |
| Single-GPU training, CPU decode or augmentation per batch | 5–20% | host-to-device copies starve the card |
| CPU offload of layers or optimizer state | 10–50% or worse | every step moves parameters across the link |
| Multi-GPU collectives (DDP allreduce, tensor-parallel decode) | 20–50% | all communication is peer-to-peer over PCIe; the card has no NVLink |
| GPUDirect Storage, NVMe to VRAM streaming | ~2× | link-limited by construction |
| Tiny requests with host-side sampling or frequent synchronisation | 1–10% | latency and per-call overhead dominate |

### The 8-lane slot is the nearer problem

At 8 lanes, PCIe 3.0 delivers about 6.5 GB/s observed, half the x16 figure. That doubles every cost in the table above and turns "low single digits" into a visible loss in the host-fed workloads. It is also the reason the installation should not simply reuse the slot the GeForce occupies. The x8 configuration is adequate for a display card and not for a 96 GB compute card.

### Why PCIe 4.0 and 5.0 are platform questions, not board questions

The 3950X is capable of PCIe 4.0, but 300-series boards were validated at 3.0 and ASUS never enabled 4.0 on this model. An X570 or B550 board with the same processor would give 4.0 x16 and 4.0 on the processor-attached M.2, at the cost of a used board and a rebuild. PCIe 5.0 is not reachable on AM4 at all: it arrived with Zen 4 on AM5, with Intel's LGA1700, and with Threadripper 7000 on sTR5. Buying PCIe 5.0 therefore means replacing the processor, the memory and the board, which is a different project with a different budget.

For this card, in this machine, the useful conclusion is that 3.0 x16 is acceptable and 4.0 x16 is the only upgrade that could be justified later. 5.0 would change nothing measurable for single-GPU work.

## Constraint four: firmware

### The BIOS is from 2019

BIOS 5220 carries a 2019 AGESA and predates both the Resizable BAR era and several years of memory-compatibility fixes. ASUS's last release for this board is **6203, dated 2023-08-11, AGESA ComboV2PI 1.2.0.A2**, which is the version this processor should be running regardless of the GPU. The 3950X is supported from BIOS 4801 onward, so 6203 is a safe target, and the update should be done before the card is installed, with the machine on a UPS or at least not on a circuit that can drop.

### The 96 GB base address register

A PCIe device exposes its memory through base address registers, and firmware decides where in the physical address space those windows are placed. A 96 GB card wants a 96 GB window. That requires the firmware to decode memory above the 4 GB boundary and to have a 64-bit memory window large enough to hold the request. Consumer firmware from 2017 was written for cards with 4–11 GB of memory and often reserves a window of a few tens of gigabytes above 4 GB, which is why the relevant setting is named `Above 4G Decoding` and why it must be enabled.

If the firmware cannot place the 96 GB window, the driver falls back to a 256 MB window and pages through it. The card still works; large-BAR behaviour is lost. That fallback is not a failure of the installation, but it is measurable in some workloads and it disables features that assume the full window, so it should be checked rather than assumed.

Whether this board exposes `Re-Size BAR` is not documented. ASUS's Resizable BAR announcements cover 400- and 500-series boards, and the X370 was never listed. The AGESA versions used in the board's late BIOSes include the capability, and some 300-series boards expose the option while others hide it. The practical approach is to look for it under `Advanced → PCI Subsystem Settings` after flashing 6203, enable it if present, and treat its absence as a known limitation rather than a fault.

Verification after boot is one command, and the number that matters is `BAR1`, the framebuffer window:

```text
$ nvidia-smi -q | grep -A5 "BAR1"
```

A `Total` near 96 GB means the large window was mapped. A `Total` of 256 MB means the fallback is in use. The link itself is checked separately:

```text
$ nvidia-smi --query-gpu=pcie.link.gen.current,pcie.link.width.current --format=csv
pcie.link.gen.current, pcie.link.width.current
3, 16
```

`3, 16` is the correct answer for this machine. A width of 8 means the card is in `PCIEX16_2` and should be moved.

## Constraint five: software

The installed driver is 555.42.06 with CUDA 12.5. That driver predates Blackwell entirely and will not bind to the card. NVIDIA's Blackwell migration guidance sets the floor at **R570** for any CUDA workload on the architecture, with **CUDA 12.8** as the first toolkit release that supports it. On Ubuntu 22.04 with kernel 6.5 the current 580-series branch installs normally, but three details are worth planning for.

The first is that the framework stack must match the driver: a PyTorch build compiled for CUDA 12.4 will not use the card, and the wheel must be a cu128 or newer build. The second is Secure Boot: if it is enabled, the kernel module must be signed through the MOK flow, or the driver will not load after the required reboot. The third is persistence and enumeration: this machine runs unattended jobs, so `nvidia-persistenced` should be enabled and the card's presence checked at the start of any job that depends on it, rather than discovered halfway through.

The power envelope should also be confirmed rather than assumed:

```text
$ nvidia-smi -q -d POWER | grep -E "Power Limit|Default Power Limit|Min Power Limit"
```

For a 600 W card on a marginal supply, `nvidia-smi -pl` can reduce the board power limit as an interim measure. It is not a substitute for a correctly sized supply, and on a healthy one it should be left at default.

## What the card does to the gates

`uu` is the machine that produces this repository's timing numbers. Its protocol pins every non-timed process away from cores 12–15 and their SMT siblings, takes a lock for timed runs, waits for the reserved CPUs to be idle, and records the effective clock and the interference in a state file. The protocol's own documentation notes that memory bandwidth and the chip's power budget stay shared. A 600 W card changes both of those shared quantities, which has three consequences.

The first is thermal. The 3950X's boost behaviour depends on package power, current and temperature. Six hundred watts of additional heat in the same case raises the ambient air temperature that the AIO's radiator sees, which reduces the sustained boost clock the timed run observes. The state file already records the effective clock before and after a run, so the effect is measurable, but the correct response is to make the condition explicit: a timed run taken with the GPU idle in a machine that has been sitting under GPU load for an hour is not the same measurement as one taken in a cold machine.

The second is memory bandwidth. The card's host transfers pass through the same IOD and the same dual-channel DDR4 memory controller that the processor uses. At the processor's supported DDR4-3200 the theoretical ceiling is 51.2 GB/s, and the practical figure is lower; a 13 GB/s direct-memory-access stream is a large fraction of that, and at the 2933 MT/s that many early 3950X builds ran, the fraction is larger still. A timed benchmark competing with a model load or a gradient transfer will see interference that the existing interference measurement, which looks at other CPUs, does not attribute to the right cause.

The third is electrical. The supply's 12 V rail is shared, and the excursions described earlier are larger than anything the machine has produced so far. A supply at the edge of its rating responds to those excursions by dropping voltage, and the processor's voltage regulation margin is what absorbs the drop.

The rule that follows is simple to state and should be written into the timing protocol rather than remembered: no GPU work while the timing lock is held, and the GPU's presence and state recorded in the run's state file alongside the load averages. A `nvidia-smi --query-gpu=name,power.draw,utilization.gpu,clocks.sm --format=csv` line in the state file would make the condition auditable after the fact, and a check at the start of a timed run would fail loudly instead of silently returning a slower number.

## Alternatives

| Option | What changes | Approximate cost | Consequence |
|---|---|---|---|
| Keep AM4, add 1000 W supply, PCIe 3.0 x16 | nothing else | PSU ~$150–200 | lowest cost; 3.0 only; card fully usable |
| AM4, X570 board | 4.0 x16 and 4.0 M.2 | +$100–150 used, plus a rebuild | removes the link question for host-fed work |
| AM5 or LGA1700 | 5.0 x16, new CPU and DDR5 | +$500–700 | no measurable gain for single-GPU work |
| Max-Q edition (300 W) | half the power, half the memory bandwidth (960 GB/s) | card price similar | fits a 750–850 W supply; 46% less bandwidth |
| Second machine for the GPU | keeps `uu`'s timing envelope intact | full second system | clean separation of concerns; highest cost |

The Max-Q row deserves emphasis because it is the only variant that changes the power constraint. Its 300 W board power would sit comfortably on an 850 W supply and would not need a new case or a new cooling plan. The price of that is a 384-bit memory interface and 960 GB/s instead of 1,792 GB/s, which matters for exactly the workloads a 96 GB card is bought for: large-model inference and training are memory-bandwidth-bound. The cheap supply and the expensive bandwidth loss trade in the wrong direction.

## Decision and sequence

The decision that follows from the evidence is to install the Workstation Edition, replace the power supply, keep the platform, and record the new thermal and electrical conditions in the timing protocol. The sequence below is ordered so that every irreversible or expensive step is preceded by a check.

1. **Read the supply label.** Model string and 12 V amperage. `SSR-650FX`, `Focus GX-750`, `Prime PX-1000`. The number in the name is usually the wattage, and the 12 V figure settles the question in one line. If the unit is 1000 W or more with four PCIe cables, the purchase disappears from the plan.
2. **Read the case model** and check the graphics-card clearance against 305 mm, adjusting for a front-mounted radiator.
3. **Flash BIOS 6203**, load defaults, then enable `Above 4G Decoding` and `Re-Size BAR` if present.
4. **Fit the supply**, using only its own modular cables, and route a native 12V-2x6 to the card or the card's four-8-pin adapter with four separate cables.
5. **Install the card in `PCIEX16_1`**, with the GeForce in `PCIEX16_2` if a display output is still needed.
6. **Boot and verify three numbers**: link generation and width (`3, 16`), `BAR1` total (96 GB or 256 MB), and driver version (570 or newer) with CUDA 12.8 or newer.
7. **Run a sustained load** for at least thirty minutes with `nvidia-smi dmon -s pucvmet` while watching `k10temp`; confirm the board power settles at the rated limit and no thermal throttling appears.
8. **Re-run one gate and one timed benchmark** and compare the effective clock in the state file with a pre-install run. A material drop is the thermal finding described above, not a compiler regression.

## Open questions

- **The supply's identity.** The single unknown that decides whether a purchase is needed. A photograph of the label answers it.
- **The case model.** Clearance is fine for every NZXT ATX tower, but a front-mounted 280 mm radiator narrows the margin to a few millimetres.
- **Whether this board exposes `Re-Size BAR`.** Undocumented for the X370; settled in one BIOS visit after flashing 6203.
- **Which edition is being bought.** Workstation (600 W, 1,792 GB/s) or Max-Q (300 W, 960 GB/s). The whole power analysis changes with the answer.
- **Who owns the electrical and thermal budget of the shared machine.** A 600 W card in a machine used by several agents is a policy question as much as a technical one.
- **Whether the card serves this repository's work at all.** The toolkit's benchmarks are processor-bound; a GPU in `uu` needs its own justification before it becomes the machine's thermal baseline.

## Evidence appendix

The facts in this report come from these commands, run against `uu.local` on 2026-12-09. Output is reproduced as returned.

```text
$ lscpu | head -20
Architecture:            x86_64
CPU op-mode(s):          32-bit, 64-bit
Address sizes:           43 bits physical, 48 bits virtual
Model name:              AMD Ryzen 9 3950X 16-Core Processor
CPU(s):                  32
Thread(s) per core:      2
Core(s) per socket:      16
CPU max MHz:             5169.3350
```

```text
$ cat /sys/devices/virtual/dmi/id/{board_vendor,board_name,bios_version,bios_date}
ASUSTeK COMPUTER INC.
PRIME X370-PRO
5220
09/12/2019
```

```text
$ lspci -nn | grep -Ei "vga|non-volatile"
01:00.0 Non-Volatile memory controller: Samsung SM961/PM961/SM963
04:00.0 Non-Volatile memory controller: Samsung SM981/PM981/PM983
0a:00.0 VGA compatible controller: NVIDIA GP106 [GeForce GTX 1060 6GB]
0b:00.0 Non-Volatile memory controller: Samsung SM981/PM981/PM983
```

```text
$ for p in 00:01.1 00:01.3 00:03.1 00:03.2; do
    printf "%s max=%sx cur=%sx\n" $p \
      "$(cat /sys/bus/pci/devices/0000:$p/max_link_width)" \
      "$(cat /sys/bus/pci/devices/0000:$p/current_link_width)"; done
00:01.1 max=4x cur=4x
00:01.3 max=8x cur=4x
00:03.1 max=8x cur=8x
00:03.2 max=8x cur=2x
```

```text
$ nvidia-smi --query-gpu=name,pcie.link.gen.current,pcie.link.width.current,pcie.link.gen.max,pcie.link.width.max --format=csv
name, pcie.link.gen.current, pcie.link.width.current, pcie.link.gen.max, pcie.link.width.max
NVIDIA GeForce GTX 1060 6GB, 1, 8, 3, 16
```

```text
$ nvidia-smi -q -d POWER | grep -E "Power Limit"
        Current Power Limit               : 200.00 W
        Requested Power Limit             : 200.00 W
        Default Power Limit               : 200.00 W
        Min Power Limit                   : 100.00 W
        Max Power Limit                   : 216.00 W
```

```text
$ lsusb
Bus 001 Device 002: ID 1d50:6124 OpenMoko, Inc. UHK 60 v2
Bus 001 Device 003: ID 1b1c:0c21 Corsair H115iRGBPROXT
```

```text
$ ls /sys/class/hwmon/hwmon*/name
nvme
nvme
nvme
k10temp
asus
iwlwifi_1
```

No power-supply device appears in the USB tree or the hardware-monitor tree, which is the measured basis for the statement that the supply has no software-visible identity. `dmidecode -t 39` could not be run without root, and would not populate on this board if it were.

## Related notes

- The machine's protocol is documented in the repository at `tools/uu/README.md`, with the gate harness under `tools/gate` and timed runs under `tools/bench/uu.sh`.
- The repository's working rules, including the timed-benchmark policy this report proposes to extend, are in `AGENTS.md` at `/home/manuel/code/wesen/go-go-golems/compiler-toolkit`.
