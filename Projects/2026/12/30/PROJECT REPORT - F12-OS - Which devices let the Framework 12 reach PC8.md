---
title: Which devices let the Framework 12 reach PC8
aliases: [F12-RUNTIME-POWER]
tags: [project, f12-os, hardware, performance, power]
status: complete
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Which devices let the Framework 12 reach PC8

Two minutes with the screen lit and Wi-Fi connected gave **7.46 W**. We then put the chipset USB controller to sleep. The next pair of measured minutes gave **5.935 W**. Both trials used generation 3, the same desktop and the same automatic SSD policy. During the second trial Glimmung could no longer see the webcam and Bluetooth radio.

> [!summary]
> The normal configuration drew **7.43 W** in the final battery comparison. We enabled automatic sleep in the SSD and kept the peripherals available. The **5.935 W** experiment reached PC8 for 69.19% of the time by temporarily disconnecting two devices. The **3.91 W** experiment also turned the screen off. Both supervised requests for system sleep returned successfully, but the chipset recorded no S0ix residency. A recovery fix tested on the charger is now on the boot card.

See [the experiment guide and scripts](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/ttmp/2026/12/30/F12-RUNTIME-POWER--runtime-device-power-and-deep-idle-on-the-framework-12/index.md), the [reader diary](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/diary/2026-12-30-291-runtime-power.md) and the [two individual minutes behind each mean](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/ttmp/2026/12/30/F12-RUNTIME-POWER--runtime-device-power-and-deep-idle-on-the-framework-12/sources/results.txt). The computer is a Framework Laptop 12 with an Intel Core i3-1315U.

## What changed between the runs?

The [previous experiment](PROJECT%20REPORT%20-%20F12-OS%20-%20How%20a%20still%20desktop%20lost%20two%20watts.md) brought Glimmung down to 8.04 W. The display began fetching pixels early enough to allow longer waits for memory. We stopped animating the fan icon and drawing intermediate angles between sensor readings on the Classic desktop. Both readings still update. Across first measured minutes, [CPU 0 awake time](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/ttmp/2026/12/30/F12-RUNTIME-POWER--runtime-device-power-and-deep-idle-on-the-framework-12/sources/wakes.txt) fell from 31.24% on the original image to 8.94% on the final battery image. Browser wakeups fell from 64.42 to 8.68 per second. Work after such a wake includes other services too.

To measure the next change, we left the internal display at 16.9% brightness and 60 Hz, the boot card inserted and Wi-Fi connected. We removed the charger and Ethernet hub. The [collector](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/ttmp/2026/12/29/F12-POWER-BASELINE--comparing-battery-use-on-the-same-framework-under-ubuntu-and-glimmung/scripts/collect.js) runs on the laptop, waits one minute for the battery gauge and samples every two seconds for two further minutes. Each minute includes both endpoints. The [reducer](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/ttmp/2026/12/29/F12-POWER-BASELINE--comparing-battery-use-on-the-same-framework-under-ubuntu-and-glimmung/scripts/compare.py) integrates discharge current times voltage over elapsed time. The processor package has its own energy counter. Divide its change in joules by elapsed seconds to obtain watts. A package state such as PC6 is a power state of the processor as a whole. Its percentage measures the share of time actually spent there.

Each row represents one run of two measured minutes. SSD APST means the drive has a table of automatic transitions. USB D3 means the chipset controller was asleep. The boot card’s separate controller was in D0 in every row. The experimental input timer in generation 3 coincided with the one-second health check.

| Run | Gen | Panel | USB | SSD APST | Input timer | Battery W | Package W | PC6 | PC8 |
|---|---:|---|---|---|---|---:|---:|---:|---:|
| [Previous default](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-package-final-on.json) | 2 | Lit | D0 | Off | None | 8.043 | 3.556 | 0% | 0% |
| [Chipset USB asleep](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-usb.json) | 2 | Lit | D3 | Off | None | 6.506 | 2.847 | 0% | 0% |
| [SSD automatic sleep](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-first-lit.json) | 3 | Lit | D0 | On | 1 s | 7.464 | 2.388 | 52.16% | 0% |
| [SSD automatic sleep and USB asleep](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-combined.json) | 3 | Lit | D3 | On | 1 s | 5.935 | 1.217 | 3.69% | 69.19% |
| [Normal configuration after experiments](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-final-lit.json) | 5 | Lit | D0 | On | None | 7.431 | 2.353 | 52.69% | 0% |
| [Screen off and USB asleep](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-dark.json) | 5 | Dark | D3 | On | None | 3.912 | 0.677 | 1.07% | 85.96% |

The extra digits let a reader reproduce the subtraction. They do not establish milliwatt accuracy. Adjacent minutes share the same boot, battery history and temperature. They show short-term spread. Generation 3 also contained an experimental input timeout, so we isolated the SSD change within one boot. The generation 2 USB comparison gave a 1.537 W difference without PC8. The two generation 5 rows change both USB and the display.

## Why the drive changes the processor’s power

Think of three separate decisions. The scheduler decides how long it can wait. The link between the processor and drive negotiates when it may sleep. The drive decides when it can stop doing work internally.

The [initial snapshot](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-start.json) and the [generation 5 snapshot](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-final-state.json) show the distinction. Both groups of logical processors had a C10 policy. At the latter observation one was running and seven were parked. The request alone gives no residency guarantee. Both ends of the PCI Express link already permitted L1 and L1.2. Those states govern the link itself. We left the settings alone. The drive initially reported no active automatic transitions. The installed policy only takes over after the driver verifies that the enable bit is clear and the table empty.

The [SSD owner](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/book/kern/devloop/js/services/ssd/service.js) now programs a volatile Autonomous Power State Transition table if the drive supports it and has no active or populated table. On this drive the first state without work is PS3. Entry and exit together can take 15 ms. If we allow that pair to occupy two percent of the idle interval, the interval must last 15 / 0.02 = 750 ms. That is the fallback calculation in [Linux 7.3](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/reference/linux/v7.3/drivers/nvme/host/core.c#L3028-L3035). We chose PS3 with its advertised 10 ms exit time. The deeper PS4 allows 75 ms to leave.

The first three little-endian entries begin with bytes `18 EE 02 00`. The low byte encodes state 3 shifted left three bits. The next three encode 750. The service reads back the enable bit and all 256 bytes. The first sector after a pause came back unchanged in 4.38 ms.

The old manual pause test now had a problem. During an ordinary pause the drive could choose PS3 by itself. The service now withdraws its own table during a manual test and restores it in the same serialized operation, including when the test read fails. [One run on generation 5](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-apst.txt) measured the consequence.

| Ten-second interval | Package W | PC6 |
|---|---:|---:|
| Table enabled | 2.464 | 52.60% |
| Table paused | 3.521 | 0% |
| Table restored | 2.308 | 53.19% |

The SSD is outside the package. In this run the package used less power in both intervals with the automatic table enabled. Those short intervals cannot tell us the SSD’s own watts or a reliable battery saving.

## Read one outstanding USB request

Run these questions in the Glimmung bench.

```js
await services.ssd.power()
await services.power.links()
await services.power.constraints()
await services.power.why()
await services.power.rest()
```

The power management controller records how long a device can wait for a response. In [the first live reading](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-first-state.json) the USB controller’s register contained 35216, or `0x8990`. Bit 15 made the low half valid. Bits 12 through 10 held 2, so the unit was 32² nanoseconds. Bits 9 through 0 held 400. The request was for 409,600 ns on accesses that consult the CPU caches. The high half carried no valid request. A valid zero delay has its own encoding. [The decoder](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/book/kern/devloop/kernel/pmc.c) exposes both halves and the mask that says which requests are ignored. We left that mask at zero.

The [inventories before and after the PC8 measurement](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-combined.json) record D0 for the boot card’s controller at `00:0d.0`. A D0 reading by itself cannot tell us how much traffic passed through it. During the [195-second controlled rest](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-combined.txt) of the chipset controller at `00:14.0`, the USB request disappeared. The webcam and Bluetooth radio disappeared from the device list and returned 353 ms after controller wake began. We did not attempt to receive a Bluetooth event during this interval. The [Bluetooth receive loop](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/book/kern/devloop/js/drivers/hci.js#L541-L555) can have a read outstanding while the radio says ready. An incoming event could be lost during a disconnect.

In generation 3 the battery difference was 1.529 W. The package difference was 1.171 W. The remaining 0.358 W cannot be assigned to either child. The intervention changed traffic, the reported tolerance and the controller’s power state together. The [power service](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/book/kern/devloop/js/services/power/service.js) therefore lists the USB request as a possible constraint.

## Two changes we withdrew

In generation 3 the first input timer expired at the same time as the once-a-second health poll. Generation 4 waited 200 ms, twice the active poll interval. The independent interrupt pin could still signal a touch. We observed [522 touchpad and 46 touchscreen reports](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-gesture.txt) and no reported lost contact. A media-key reset took about 12 ms longer from D3. The [battery mean](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-second-lit.json) differed by only 0.054 W across builds. [Suspending the audio controller as well](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-audio.json) changed the same-boot mean by another 0.076 W. Neither passed our 0.1 W decision threshold. The installed image keeps both drivers immediately available.

## A dark panel, a sleeping system and the next boot

The dark run still had about 62 CPU 0 wakeups per second. The display was dark at every sample and issued no new flips. PC10 remained at zero. We then restored the screen and USB and requested a separate guarded 20-second system sleep. All 13 addressed PCI functions went to D3 and returned. [The kernel’s saved record](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-wake.txt) says PC2 for 19,999 of 20,001 ms. The package drew 3.526 W. The chipset’s SLP_S0 residency counter stayed still. At about 12.7 V over 21 wall-clock seconds, each 1 mAh step in remaining charge represents about 2.18 W. Three steps cannot give us a precise sleep power measurement.

After that wake Manuel asked what was using 15 W. [The platform estimate was 14.72 W](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-now.json), of which the package counter reported 4.53 W, while the battery was charging. The battery was receiving about 28 W (13.328 V × 2.114 A). The platform estimate is a separate reading, and the counters cannot reconstruct wall power. The screen had lit again, but [the log](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-recovery.txt) showed that the initial probe found no running display pipe. Startup had skipped the memory-sleep request. Later panel recovery never repeated the check. Restoring the request brought [PC6 back to 52.2%](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-settled.json). Charge current changed too. The difference in platform readings cannot all be assigned to the fix.

[The corrected kernel](https://github.com/wesen/2026-12-24--f12-os/commit/0b68928) keeps the request pending through panel recovery. On the [supervised AC repeat](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-recheck-s0ix.txt), a saved error explained that a guard refused a display register write during shutdown. The guard remains in place. S0ix still failed. [After the restart](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-recheck-return.json) memory permission returned automatically and PC6 reached 51.5%. [Generation 8 on the boot card](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-30-runtime-recheck-keep.txt) has CRC `3a9e3264`. Its recovery was verified on AC. Generation 5 supplied the comparable discharge figures.

## Where to look next

[Ubuntu on the same laptop](https://github.com/wesen/2026-12-24--f12-os/blob/833c63e/notes/hw-runs/2026-12-29-baseline-ubuntu-main.json) drew 3.901 W with its screen lit, including 0.408 W at the package. The normal Glimmung result leaves a 3.530 W gap. Of that, 1.945 W appears in the package comparison. The remaining 1.585 W is a difference between two whole-system balances. The desktops do different work.

The strongest measured lead for everyday use is suspending chipset USB while preserving pending transfers and remote wake. Test incoming Bluetooth input and a first camera request after idle. For system sleep, capture the rejected register, old value and proposed value before changing the shutdown sequence. A working PC8 desktop and a working S0ix transition require different evidence.
