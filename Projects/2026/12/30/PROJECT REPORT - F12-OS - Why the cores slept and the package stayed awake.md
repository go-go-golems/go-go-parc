---
title: Why the cores slept and the package stayed awake
aliases: [F12-POWER-BASELINE, Glimmung and Ubuntu on battery]
tags: [project, f12-os, hardware, performance, power]
status: complete
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Why the cores slept and the package stayed awake

We ran two operating systems on the same Framework Laptop 12 with an Intel Core i3-1315U. The battery gauge gave **about 10 W on Glimmung and 4 W on Ubuntu** with their desktops visible. What kept Glimmung busy? The core counters alone could account for less than a watt of difference. The package around the cores behaved very differently.

This compares the complete installed systems, including the kernel, desktop, drivers and power policy. We cannot isolate the kernel’s contribution. The most useful new observation was a pair of two-minute records. They are short, in a fixed order and from one computer. They give us a direction for the next experiment. They cannot predict a day of battery life or prove that one device caused the difference.

## What changed between the two boots

The [Glimmung capture](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/notes/hw-runs/2026-12-29-baseline-glimmung.json) came from kernel CRC 091d6d2e with the Classic engineering desktop showing Agent. [Ubuntu](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/notes/hw-runs/2026-12-29-baseline-ubuntu-main.json) ran kernel 7.3.0-23-generic and GNOME with the powersave governor and balance_power preference. Both used their own power policies. The desktop software itself is part of what we measured.

We left the boot card inserted, kept Wi-Fi associated, removed the Ethernet hub and disconnected the charger. We used the internal 60 Hz panel with the backlight on for 16,224 of every 96,000 steps. Both systems measured 16.9%. A slider position alone would have been ambiguous. The laptop stayed open and awake. We allowed the battery gauge one minute to settle. Each system then recorded locally every two seconds for two consecutive one-minute windows. We kept profiling and remote screen viewing off.

| Measurement | Glimmung 1 | Glimmung 2 | Ubuntu 1 | Ubuntu 2 |
|---|---:|---:|---:|---:|
| Battery W | 10.218 | 10.233 | 3.942 | 3.861 |
| Platform counter W | 11.508 | 11.474 | 0.666 | 0.584 |
| Package W | 5.044 | 5.022 | 0.417 | 0.399 |
| CPU cores W | 0.834 | 0.812 | 0.052 | 0.053 |
| Package C2 | 66.95% | 68.12% | 9.13% | 9.14% |
| Package C6 | 0% | 0% | 3.02% | 3.44% |
| Package C8 | 0% | 0% | 82.93% | 83.86% |

The two windows on each boot share thermal history and a rolling gauge. Treat them as a drift check. The [full table](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/ttmp/2026/12/29/F12-POWER-BASELINE--comparing-battery-use-on-the-same-framework-under-ubuntu-and-glimmung/sources/paired.md) identifies rejected conditions and includes the other residency counters. Each row uses the elapsed time of its own machine. The two monotonic clocks have unrelated origins.

After Ubuntu we [booted Glimmung again](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/notes/hw-runs/2026-12-29-baseline-return.json) with the same kernel and no hub. The second Glimmung boot gave 10.081 and 10.110 W, with another 26 mAh gone in two minutes. The fresh-boot gap was 6.19 W. Together these observations support a gap of roughly 6 W. The extra digits in the table let a reader check the calculations. The following Paper Clock test acknowledged 59.39 and 59.37 pictures per second. The [return comparison](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/ttmp/2026/12/29/F12-POWER-BASELINE--comparing-battery-use-on-the-same-framework-under-ubuntu-and-glimmung/sources/return.txt) preserves both checks.

## Counting energy three ways

First take the battery voltage in millivolts and the magnitude of discharging current in milliamperes. Divide their product by a million for watts. We integrate successive readings by averaging each pair and multiplying by elapsed seconds. The sum is joules. Divide by the whole interval for average watts.

A second calculation checks the scale with a different field of the same gauge. Remaining capacity fell from 4,191 to 4,165 mAh on Glimmung and from 4,011 to 4,001 mAh on Ubuntu. At about 13.1 V, 26 mAh over two minutes gives about 10.2 W. Ten mAh gives 3.9 W. One step in the capacity field would change that estimate by about 0.39 W. These readings cannot resolve hundredths of a watt.

Finally, the processor exposes a family of energy counters. In the first Glimmung minute register 611h went from 275,084,023 to 280,042,450. The unit register 606h gave 16,384 counts per joule. Divide 4,958,427 counts by 16,384, then by 60.001 seconds. That gives 5.044 W at the package. Use the same calculation for register 64Dh, the platform estimate, with unsigned 32-bit differences across a wrap.

The platform estimate is the surprise. It exceeded the gauge by about 1.27 W on Glimmung and fell short by about 3.28 W on Ubuntu. Using this counter alone would put the difference at nearly 11 W. We cannot transfer a correction factor between these conditions. Whether the counter loses coverage during deep package rest is an open question. The battery gauge is our only basis for comparing total system power here. We do not add the platform and package estimates.

## What can sleep together

The processor has two performance cores, each shared by two logical processors, and four efficiency cores. In the first Glimmung minute, the first performance core spent 4.16% of the time in C6 and 63.57% in C7. Its sibling showed the same values. Adding them would count the same time twice. The other performance core was in C7 for 99.99%. The efficiency cores were almost continuously in C6.

A core state describes an individual core. A package state accounts for the shared parts as well. The OS requests core idle states. The hardware determines the package state from the simultaneous requirements of the cores, the graphics hardware and platform devices. [Intel 743844-015, sections 3.2.4 and 3.2.5](https://cdrdv2-public.intel.com/743844/743844-015.pdf#page=66) describes the distinction. The same number in C6 and PC6 has a different scope. Under Glimmung CPU 0 was active about 31% of the first minute. The browser accounted for about 64 wakeups per second and the panel received about 61 display requests per second. In a separate short test, switching from Classic to Paper with the clock hidden brought package power down from about 5.04 W to 4.67 W. This changes more than the redraw rate. It does show how much of the difference persisted on a quieter desktop.

The drawing engine spent essentially the entire quiet interval in its low-power state, RC6, on both systems. The display engine can still retrieve the pixels on each refresh. Subtracting core and graphics estimates from the package gives 4.21 W on Glimmung and about 0.36 W on Ubuntu. The resulting difference of about 3.9 W is an accounting residual. No meter measures that residual directly. Shared hardware and differences in how the counters estimate energy could both contribute. We have no measurement assigning it individually to cache, fabric, display or memory control.

## Two ways this experiment could have misled us

Asking for the display to switch off did not make it stay off. Our collector had just dismissed the saver. The display service interpreted that as recent input. We excluded the lit windows, waited for the two-second input condition to clear and checked the driver and service again. In [the corrected run](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/notes/hw-runs/2026-12-29-baseline-retry.json) the panel was dark and the laptop stayed awake. With Ethernet attached Glimmung went from about 5.25 W package with the panel on to 3.46 W off. It reached PC3 for about 56% and never reached PC6. This intervention also changed desktop work and display traffic, so the difference cannot be assigned to the lamp.

The second mistake would have been to infer the state of the whole Type-C subsystem from a single PCI device. [Table 10, page 74](https://cdrdv2-public.intel.com/743844/743844-015.pdf#page=74) describes limits on package states when that subsystem is active. Ubuntu recorded device 00:0d.0 in D0 and reached PC6 for 81–82% of the first two [hub windows](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/notes/hw-runs/2026-12-29-baseline-ubuntu-hub.json). The software device state at an endpoint cannot establish the hardware subsystem state over ten seconds. Ubuntu also had the chipset USB controller 00:14.0 in D3hot while Glimmung reported D0. This is a candidate for isolation.

## What we built

The [Glimmung collector](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/ttmp/2026/12/29/F12-POWER-BASELINE--comparing-battery-use-on-the-same-framework-under-ubuntu-and-glimmung/scripts/collect.js) runs in the existing development evaluator. It keeps samples in memory so the network can disappear. We learned to restore the Wi-Fi firmware from the card after powering down the radio. The original call to start alone failed. Manuel reconnected Ethernet and we recovered all completed blocks. The corrected test ended with Wi-Fi joined.

The [Ubuntu collector](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/ttmp/2026/12/29/F12-POWER-BASELINE--comparing-battery-use-on-the-same-framework-under-ubuntu-and-glimmung/scripts/ubuntu.py) takes the equivalent measurements locally and records Linux runtime power management, PCIe link settings, display state, interrupts and CPU policy. It needs a local administrator prompt for the energy registers. The wrapper restores the original lamp and GNOME settings. We compared file checksums before interpreting results. The [replay instructions](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/ttmp/2026/12/29/F12-POWER-BASELINE--comparing-battery-use-on-the-same-framework-under-ubuntu-and-glimmung/reference/02-replay.md) cover both systems. The comparator keeps missing counters distinct from zero, flags inconsistent conditions and reports native workload tests separately.

The first GTK clock failed to draw because its Cairo binding lacked a converter. We retained the [failed trial](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/notes/hw-runs/2026-12-29-baseline-ubuntu-failed.json) and the CPU test that preceded it. A version using GTK scene transforms reported 1,260 callbacks including warm-up in the [corrected trial](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/notes/hw-runs/2026-12-29-baseline-ubuntu-animated.json). Callbacks cannot prove physical presentation. A GTK clock and Paper Clock exercise different renderers, and Python and JavaScript perform the integer loop differently. Neither gives a controlled comparison of OS overhead.

## What to try next

Start with display memory watermarks. These set how much pixel data the display engine keeps ready before memory can become unavailable briefly. [Section 19.4](https://github.com/wesen/2026-12-24--f12-os/blob/6af0834df45a844ba851b655b43fbcd246e13927/book/src/ch19.html) records a previous experiment on this machine. Enabling higher watermark levels and the associated hardware workaround allowed PC3 behind a lit screen. In this baseline Glimmung reported that the additional levels were off. Compare the same lit desktop before and after, check for display underruns and visible corruption, and use battery discharge and residency together. Then investigate the remaining devices if PC6 and PC8 stay absent.

The method transfers to another laptop. Verify the physical conditions, check the scope of each counter, and measure the same completed work. The registers, available idle states and particular devices described here belong to this machine.
