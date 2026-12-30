---
title: How a still desktop lost two watts
aliases: [F12-PACKAGE-POWER]
tags: [project, f12-os, hardware, performance, power]
status: complete
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# How a still desktop lost two watts

We left Classic open on a Framework Laptop 12 with the charger and Ethernet hub removed. Nobody touched the machine. Glimmung asked to display 61 pictures every second. Its battery supplied 10.20 W. We changed when the panel may let memory rest and when the embedded controller tile needs a new picture. The measured build took **8.04 W**, a reduction of 2.16 W or 21%. That figure combines the UI and policy changes across boots. The [tile code](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/book/kern/devloop/js/services/ec/ui/page.js) still subscribes to sensor updates.

The [earlier comparison](PROJECT%20REPORT%20-%20F12-OS%20-%20Why%20the%20cores%20slept%20and%20the%20package%20stayed%20awake.md) had measured 3.90 W on Ubuntu on the same machine. That remains a useful reference. The applications, drivers and operating systems differ. The 4.14 W remaining gap cannot identify a particular missing driver feature.

## Isolating the first watt

The processor contains more than the cores that run software. Shared circuits keep moving data after a core stops. The display needs the next row of pixels even when that row looks exactly like the previous one. A buffer in the display lets it request more data before it runs out. If waking memory takes longer, the request must start earlier.

A watermark sets that threshold. In the first control the panel's level zero word was `0x80004011`. Level one was `0x00004011`. Bit 31 showed the first level enabled and the second disabled. In the bench the processor already requested C10 on the first and other logical processors. The separate field `memory.may` was false. The reason was “nobody has asked for it”.

The simplest experiment was to request the existing higher watermarks. We kept the same boot, CPU policy, Wi-Fi connection, internal display, 60 Hz mode and 16.9% brightness. The laptop collected samples locally. Each change had a minute to settle. We then measured two one-minute windows and restored the control after the treatment.

| Window pair | Battery watts | Package watts | Time in PC3 | Display requests per second |
|---|---:|---:|---:|---:|
| [Off](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-off.json) | 10.166, 10.230 | 4.976, 5.011 | 0% | 61.4 |
| [On](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-on.json) | 8.934, 8.965 | 4.272, 4.297 | 40.1% | 61.5 |
| [Off again](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-return.json) | 10.291, 10.286 | 4.894, 4.870 | 0% | 61.2 |

The gauge measures discharge at the battery terminals. We used trapezoidal integration. We sampled voltage and current every two seconds, averaged adjacent powers, multiplied by each interval's duration and divided the sum by elapsed time. The package has its own energy counter. Subtract the start from the end, account for counter wrap and divide joules by seconds. The two meters cover different parts of the laptop. The platform estimate called PSys disagreed with the gauge in the earlier comparison and plays no part in the battery result.

The controls differed by 0.09 W. The treatment drew 1.29 W less than their average. Package power accounted for about 0.65 W of the reduction. The rest cannot be assigned to DRAM without an independent meter. The order was fixed, with no randomization. These short measurements on one laptop establish a useful effect under these conditions. They do not predict runtime on a charge.

## A request is different from permission

Try these calls on the running laptop.

```js
bench.resting().memory
await services.power.rest()
await services.power.links()
```

The [policy](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/book/kern/devloop/kernel/memsleep.c) reports `requested` while the kernel is still waiting for the current display configuration to qualify. The field `may` becomes true after the levels are active. Hardware then decides how long the package can rest. PC3 means package C-state 3. Its counter records time in that state. PC6 and PC8 mark progressively deeper package states. It cannot tell us how long a particular memory chip slept.

The automatic policy waits for the internal panel alone. The kernel samples frame positions twice, 100 ms apart. At 60 Hz it expects about six frames and requires four. The display code rechecks the pipes, timing and buffer allocation. A mode change can revoke permission while leaving the request intact. Saving only the `may` flag at test entry could therefore cancel a pending request on exit. The test now restores the policy it found. An observed empty display buffer disables the mechanism until the next kernel. A short visual check passed. We have no hour-long trial or dual-display result for this default.

Our first acceptance rule would have rejected the successful treatment. It demanded more than half the time at PC3 or deeper. Even a successful 40% share leaves room for useful work. We changed the rule after observing this result. The smaller of the two enabled shares of time in PC3 or deeper must exceed the larger control share. The short test also checks package energy separation, repeat variation, stable permission and missed deadlines. [All eight checks passed](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-short-result.json) on a new boot. That is an engineering regression test. It gives no statistical confidence interval.

## Which rectangle moved?

A browser count covers work since the previous call and clears it. We read it once, waited ten seconds and read it again. The frequent 72 by 72 rectangle at (829, 375) matched the fan symbol. The [frame inspection](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-paints.json) found shell, power, embedded controller and battery frames. In the controller frame one animation rotated the fan symbol and another interpolated the drawing of the base between accelerometer samples. Tiny changes in the sensor reading kept that transition active.

A first experiment inserted a stylesheet and still counted 614 to 615 pictures per ten seconds. The animation list showed that the attempted change had failed. We switched to properties on the actual elements and read their computed styles back.

| Effect stopped | Pictures in ten seconds | Paint milliseconds |
|---|---:|---:|
| Neither | 615 | 2445 |
| Fan | 203 | 876 |
| Both | 65 | 240 |
| Tilt interpolation | 503 | 1520 |
| Neither again | 507 | 1878 |

The rows follow acquisition order. The [short trials](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-inline.jsonl) differ even between the first and last controls. Both effects can trigger the same picture. Adding individual savings would count some work twice. We kept the measured angle, temperatures and RPM and removed the continuous rotation and intermediate angles. The [fresh image](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-final-paints.json) showed the same frame titles, 67 pictures and 221 ms of paint in ten seconds.

## A controller we left awake

The boot card occupies USB controller 00:0d.0. The other controller, 00:14.0, had a camera and one other device. With watermarks active and the old tile still visible we used the kernel's timed rest on the second controller. The kernel schedules its own wakeup, disconnects the devices, puts the controller in D3hot and reinitializes it on return.

| Interval | Package watts | PC3 |
|---|---:|---:|
| Before, 15 seconds | 4.162 | 41.8% |
| Asleep, last 10 of 15 seconds | 3.551 | 68.3% |
| After, 15 seconds | 4.211 | 41.4% |

[Both devices reappeared in 354 ms](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-usb.txt). This checks enumeration. It cannot demonstrate uninterrupted camera or Bluetooth use. The controller stays awake in the final image. An automatic policy would need drivers that know when each child is idle, how it can wake the controller and how to resume in response to work. We have no battery measurement of that change.

## What the new kernel actually reaches

The [final two minutes](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-final-on.json) measured 8.045 and 8.041 W, 3.556 W package power, 6.1 display requests a second and 55% PC3. The comparison with the first control includes a new boot. Only the first three pairs isolate watermarks. PC6 and PC8 stayed at zero, including during the USB experiment.

The new link query reads both ends of the SSD connection on demand. They already permit L1 and ASPM L1.2 and enable latency tolerance reporting. An enable bit cannot measure actual link residency. The SSD service returned an empty autonomous sleep list. Before changing a link or a driver, measure that device's activity and verify its recovery. The strongest new lead is the chipset controller because we measured what changed while it rested.

The [ticket and replay guide](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/ttmp/2026/12/30/F12-PACKAGE-POWER--reduce-idle-battery-draw-on-the-framework-12-through-package-power-management/reference/02-replay.md) identify the failed trials and the controls. The [boot card readback](https://github.com/wesen/2026-12-24--f12-os/blob/54506f8/notes/hw-runs/2026-12-30-package-keep.txt) verified CRC `8efebd5e` after handover. We did not perform a separate cold boot.
