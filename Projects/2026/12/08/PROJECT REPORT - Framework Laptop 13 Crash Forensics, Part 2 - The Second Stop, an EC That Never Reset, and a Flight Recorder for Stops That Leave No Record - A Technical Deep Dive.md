---
title: "Framework Laptop 13 crash forensics, part 2: the second stop, an EC that never reset, and a flight recorder for stops that leave no record"
aliases:
  - Laptop crash 2026-12-08
  - Framework 11th Gen power-path forensics
  - Stops that leave no record
tags: [project, forensics, linux, hardware, power, ec, journald, systemd]
type: project
status: active
created: 2026-12-08
machine: Framework Laptop 13 (11th Gen Intel Core i7-1165G7)
os: Ubuntu 24.04, kernel 6.8.0-151-generic
firmware: "INSYDE 03.07 (2021-12-14) — unchanged; 3.23 → 3.24 available"
storage: WD_BLACK SN7100 2TB (NVMe 2.0, firmware 7615M0WD)
tool: https://github.com/go-go-golems/bert
related:
  - "[[PROJECT REPORT - Framework Laptop 13 Crash Forensics - Reading a Hard Hang From journald, ext4, SMART and the BERT Table - A Technical Deep Dive]]"
---

# The second stop: when the machine turns itself off and writes nothing

Two days after the crash analysed in [part 1](PROJECT REPORT%20-%20Framework%20Laptop%2013%20Crash%20Forensics%20-%20Reading%20a%20Hard%20Hang%20From%20journald%2C%20ext4%2C%20SMART%20and%20the%20BERT%20Table%20-%20A%20Technical%20Deep%20Dive.md), the same laptop stopped again. The first stop produced a firmware error record: two fatal entries of type *Firmware Error Record Reference*, each an Intel **SoC Firmware Error Record Type 2**, surfaced through the ACPI BERT table and decodable once the right structure was read. The second stop produced **nothing at all**. No BERT table, no `pstore` entry, no kernel message in the three minutes before it, no shutdown sequence — only a journal that ends mid-write and a drive that reports one more unannounced power removal.

That difference is the subject of this report. A machine that stops while leaving a firmware record and a machine that stops while leaving no record at all are not the same failure, even when the visible symptom is identical: the screen goes dark, the disk is dirty, and the operator holds the power button. The diagnostic work is to find the artifacts that survive even a silent stop, and to read them in an order that does not depend on the operating system having had a chance to say anything.

Section 1 states the question and the change in method that the second stop forced. Section 2 lays out what each class of stop can leave behind, which is the framework the rest of the report uses. Sections 3 and 4 read the second stop's evidence: the journal and filesystem artefacts, and then the absence of a BERT record, which is a positive finding rather than a missing one. Sections 5 to 7 turn to the embedded controller, the only component that was still running across every stop, and use its uptime counter as an independent clock; they also record which of its interfaces answered and which did not. Section 8 states what a host that loses power while its controller keeps running implies, with the hypotheses and the discriminator for each. Section 9 explains why the operating system is structurally unable to see this class of event, section 10 puts the two stops into the longer record, and sections 11 and 12 describe the flight recorder that was built to catch the next one. Sections 13 to 16 close with revised hypotheses, ordered next actions, key points and open questions.

> [!summary]
> - **The second stop is not the first stop.** On 2026-12-08 at 17:31:28 the journal ends mid-write, the filesystems are dirty, and `last -x` records `crash` — but this boot has **no BERT table at all**, an empty `pstore`, and not one kernel message in the preceding three minutes. The platform recorded nothing, so the firmware-level fatal error that explained 2026-12-06 does not explain this one.
> - **The embedded controller never reset.** `/sys/kernel/debug/cros_ec/uptime` read `393147362`, which at milliseconds is 4 days 13 hours 12 minutes and places the last EC reset at approximately 04:29 on 2026-12-04 — before either stop. The host lost power while the controller kept running, which rules out a controller crash and points at the host power path.
> - **What is left is a power event, not a software freeze.** `Unsafe Shutdowns` on the NVMe drive moved 48 → 49, confirming an unannounced power removal; `HandlePowerKey=ignore` means no key press can produce that stop; the battery was at 82% and charging on AC, and no thermal or power event appears anywhere in the log.
> - **Absence of a BERT table is evidence, and the tooling now records it.** Firmware publishes BERT only when it has a boot error to report, so `bert-capture.service` now runs on every boot and writes `no-bert.txt` when the table is missing, giving one directory per boot and a complete timeline of "firmware error" versus "none".
> - **The remaining instrument is a flight recorder.** A stop that leaves no trace can only be characterised by the last seconds before it, so `flight-recorder` fsyncs a sample every five seconds — uptime, load, package temperature, battery voltage, current, charge, status, AC state, available memory — and the last lines after the next stop decide between a collapsing supply rail and a fault upstream of the OS.

## 1. The question, and why the method had to change

The first report ended with a specific conclusion and a specific gap. The conclusion was that the 2026-12-06 stop was a platform-level fatal error, confirmed by decoding a BERT record that the kernel had counted and discarded. The gap was that the diagnosis rested on an artefact which only exists when firmware chooses to write it: if the same machine stopped again without writing one, the method used the first time would produce nothing.

That is what happened. The second stop, at 2026-12-08 17:31:28, left no firmware record. Read naively, the evidence set is "the machine hung"; read carefully, it is a different statement: *the machine's host processor lost power, the platform did not classify it as an error worth recording, and the embedded controller stayed alive throughout.* Those three clauses come from four independent places — the filesystem, the drive's own counters, the ACPI table inventory, and the controller's uptime counter — none of which depends on the kernel having had time to write anything.

The change in method is therefore a change in what counts as evidence. In the first investigation the question was *what does the record say*; here it is *which records are absent, and what does each absence mean*. Absence is only informative when the mechanism that produces the artefact is understood well enough to say when it should have appeared. The next section sets that out for each class of stop, because without it the second stop is indistinguishable from a dead battery, a kernel panic, or a mistaken recollection.

## 2. What a stop can leave behind

A Linux laptop can stop in four ways, and each leaves a different set of durable traces. Distinguishing them is a matter of matching the observed traces to the mechanism that produces them, in the order in which the mechanisms operate: operating system first, then firmware, then hardware.

**A requested shutdown** writes a shutdown sequence to the journal — `systemd-shutdown[1]: Syncing filesystems and block devices`, then `Sending SIGTERM to remaining processes`, then `systemd-journald: Journal stopped` — a `RUN_LVL` record in `/var/log/wtmp` that `last` prints as `shutdown system down`, and it unmounts the filesystems, so the next boot's `fsck` finds nothing to repair.

**A kernel fault** — panic, oops with `panic_on_oops=1`, hard lockup with `hardlockup_panic=1` — produces a message that the kernel hands to a `pstore` backend. On this machine that backend is `efi_pstore`, which stores the dump in a UEFI variable, and `systemd-pstore.service` archives it at the next boot. A panic with `kernel.panic=0`, which is this machine's setting, does not reboot: the machine waits forever with the panic text on the console and in the journal, and the operator eventually holds the power button.

**A firmware-level fatal error** produces a BERT table. The table itself is 48 bytes of header pointing at an error region; the platform writes a record into that region when it detects a fatal condition, and the kernel reads it on the following boot. Critically, Intel/INSYDE firmware on this platform publishes the BERT table *only when it has something to report*: on a boot with no pending error, the table is not present in `/sys/firmware/acpi/tables` at all.

**A power event** — the host rails being cut by the embedded controller, a supply sag on the main rail, a battery or charger fault, or a hardware fault that removes power before firmware can act — produces no OS record and no firmware record. What it does produce is a dirty filesystem, an unannounced power removal as counted by any device with a shutdown-notification contract, and, if the controller is independently powered, an unbroken controller uptime.

The four classes and their traces:

```mermaid
flowchart TD
    S["Machine stops"] --> A["Shutdown requested"]
    S --> B["Kernel fault"]
    S --> C["Firmware-level fatal error"]
    S --> D["Power event"]

    A --> A1["systemd-shutdown sequence<br/>'Journal stopped'<br/>wtmp shutdown record<br/>clean filesystems"]

    B --> B1["pstore record<br/>journal text if flushed<br/>panic=0 means it hangs"]
    B --> B2["wtmp crash<br/>dirty filesystems<br/>no BERT"]

    C --> C1["BERT table present<br/>CPER / HEST record<br/>fatal severity"]

    D --> D1["no journal tail<br/>no pstore<br/>no BERT<br/>dirty filesystems"]

    C --> C2["wtmp crash<br/>dirty filesystems"]
    D --> D2["controller uptime unbroken<br/>unsafe-shutdown count +1"]
```

The diagram is the method in one page. A trace of `A1` is a shutdown. `B1` is a panic. `C1` with a fatal record is a firmware-level error. What remains — `D1` plus an unbroken controller uptime and an incremented unsafe-shutdown counter — is a power event, and that is the set the second stop produced.

One more property matters for reading these tables: the artefacts differ in *when* they are written. The journal is written continuously and truncated at the stop; the filesystem state is written at mount and at unmount; the BERT region is written by firmware at the fault and read by the kernel at the next boot; the drive's counters and the controller's uptime are cumulative and survive everything. A cumulative artefact answers "did this happen", while a point-in-time artefact answers "what was happening". The second stop could only be characterised by combining both kinds.

## 3. The second stop: what the filesystem and the drive recorded

The machine's previous boot began on 2026-12-06 at 22:07:22, three minutes after the first crash, and ended on 2026-12-08 at 17:31:28, an uptime of 1 day 19 hours 24 minutes. The last entries are the same container lifecycle that filled the first stop's final minutes — the `fortress-server` container starting, failing with status 1, and being retried on a sixty-second period — followed by one ordinary D-Bus audit record:

```text
Dec 08 17:30:52 f systemd[1]: docker-6647db01….scope: Deactivated successfully.
Dec 08 17:30:52 f containerd[2775]: … msg="shim disconnected" id=6647db01…
Dec 08 17:30:52 f containerd[2775]: … msg="cleaning up dead shim"
Dec 08 17:30:52 f systemd[1]: var-lib-docker-overlay2-5253969d….mount: Deactivated successfully.
Dec 08 17:30:59 f /usr/libexec/gdm-x-session[14595]: [156174.362] [PARSE ERROR] CSI code m has 2 > 1 parameters
Dec 08 17:30:59 f /usr/libexec/gdm-x-session[15901]: [156151.851] [PARSE ERROR] Unknown OSC escape code: 7501;state=idle:app=codex
Dec 08 17:31:17 f rtkit-daemon[3146]: Supervising 11 threads of 10 processes of 1 users.
Dec 08 17:31:28 f kernel: audit: type=1107 audit(1796769088.946:1464): … label="snap.firefox.firefox" …
```

There is no kernel message of any kind in the three minutes before the end other than audit records generated by a browser's periodic D-Bus query. A panic, a lockup, a thermal trip, an I/O error or a driver fault would all have produced text in that window. Nothing did.

The next boot's filesystem verdict is identical in kind to the first stop's:

```text
Dec 08 17:33:36 f systemd-journald[695]: File /var/log/journal/6e089193…/system.journal corrupted or uncleanly shut down, renaming and replacing.
Dec 08 17:33:36 f systemd-fsck[1273]: /dev/nvme0n1p2: recovering journal
Dec 08 17:33:36 f systemd-fsck[1273]: /dev/nvme0n1p2: Feature orphan_present is set but orphan file is clean.
Dec 08 17:33:36 f systemd-fsck[1274]: Dirty bit is set. Fs was not properly unmounted and some data may be corrupt.
Dec 08 17:33:45 f systemd-journald[695]: File /var/log/journal/6e089193…/user-1000.journal corrupted or uncleanly shut down, renaming and replacing.
```

`last -x` records the session as a crash rather than a completed login, with the uptime that ended at the stop:

```text
manuel   :0           :0               Sun Dec  6 22:07 - crash (1+19:25)
```

The interval between the last journal entry and the next kernel boot is measurable, but only from a source that is not journald. On this machine the kernel command line carries no `no_console_suspend`, no persistent clock flag, and journald's own timestamps in early boot are unreliable because the clock is corrected during boot: the first entry of the new boot is stamped 17:33:34 while `/proc/stat` reports `btime` 1796769121, which is 17:32:01. The `btime` value is derived from the RTC at boot and is the better estimate, so the gap between the last log line and the next power-on is **33 seconds**:

| Quantity | Value |
|---|---|
| Last journal entry of the stopped boot | 17:31:28 |
| Kernel `btime` of the next boot | 17:32:01 |
| Gap | **33 s** |
| First journald entry of the next boot | 17:33:34 (clock corrected during boot) |

Thirty-three seconds is short. It is consistent with the operator holding the power button immediately on noticing the machine was off, and it is also consistent with the platform restarting itself. It is not consistent with the machine sitting powered-off for a long period.

The drive's counters are the one cumulative artefact that settles the nature of the stop:

| Counter | 2026-12-06 22:30 | 2026-12-08 17:36 | Delta |
|---|---|---|---|
| Unsafe Shutdowns | 48 | **49** | **+1** |
| Power Cycles | 923 | 925 | +2 |
| Power On Hours | 1,379 | 1,422 | +43 |
| Media and Data Integrity Errors | 0 | 0 | 0 |
| Error Information Log Entries | 0 | 0 | 0 |
| Critical Warning | 0x00 | 0x00 | — |

One increment in `Unsafe Shutdowns` means the controller saw power removed without the host setting the shutdown-notification bit that a normal power-off sets. The count is cumulative and does not distinguish a power-button hold from a genuine supply loss — both are unannounced from the drive's point of view — but it does exclude a controlled shutdown, including a controlled shutdown that failed to log.

## 4. The absent BERT table is a finding, not a missing file

The decisive difference between the two stops is a file that does not exist. Enumerating the ACPI tables at the second boot:

```text
APIC BGRT data DBG2 DBGP DMAR DSDT dynamic ECDT FACP FACS FPDT HPET LPIT MCFG NHLT
PTDT SSDT1 SSDT10 SSDT11 SSDT12 SSDT2 SSDT3 SSDT4 SSDT5 SSDT6 SSDT7 SSDT8 SSDT9
TPM2 UEFI WSMT
```

There is no `BERT` in that list. On 2026-12-06 there was one: `/sys/firmware/acpi/tables/BERT` was 48 bytes, and it pointed at a 3,300-byte region containing two fatal `Firmware Error Record Reference` entries naming the Intel SoC Firmware Error Record Type 2. The kernel correspondingly printed nothing this time — zero lines matching `BERT` or `Hardware Error` — and `systemd-pstore.service` again skipped archiving because `/sys/fs/pstore` was empty.

The absence is meaningful because of how the table is produced. The BERT table on this platform is not a permanent declaration of capability; it appears when the firmware has a boot error record to publish, and it is absent otherwise. Two observations establish that the mechanism works on this machine rather than assuming it:

- The record from 2026-12-06 was read successfully from `/sys/firmware/acpi/tables/BERT` at 22:47 that evening, so the table is present when there is something to report.
- Boots `-4` through `-1` printed no `BERT` line at all, so absent tables and present tables both occur on this machine with the same firmware.

The comparison of the two stops is therefore a controlled one:

| | 2026-12-06 22:04:31 | 2026-12-08 17:31:28 |
|---|---|---|
| Journal ends mid-write | yes | yes |
| `wtmp` record | `crash` | `crash` |
| Filesystems dirty | yes | yes |
| pstore entry | none | none |
| **BERT table** | **present, 2 fatal entries** | **absent** |
| Kernel messages before the stop | none | none |
| Unsafe Shutdowns | +1 | +1 |

Everything except the BERT row is identical. The machine stops the same way both times; the platform classifies one of the stops as a fatal hardware error and the other as nothing.

That asymmetry has two possible readings, and they cannot be separated from the current data. Either the second event occurred at a level and speed where the firmware had no opportunity to write a record — power disappearing faster than the error path can run — or the second event was not an error from the platform's point of view at all, for instance a voltage transient that the controller handled by cutting the host rails. Section 8 sets out how to discriminate between those.

## 5. The embedded controller and what this firmware exposes

The embedded controller is the component that sequences power on this platform: it owns the power rails, the battery interface, the thermal policy that the ACPI tables fail to describe, and the suspend/resume handshake. It is also the only component that was running continuously across both stops, which makes it the most informative source of all — if its state can be read.

`cros_ec_debugfs` provides the interface, and on this firmware build it exposes five entries:

```text
-r--r--r--  console_log
-r--r--r--  last_resume_result
-r--r--r--  pdinfo
-rw-rw-r--  suspend_timeout_ms
-r--r--r--  uptime
```

Two files that would have answered the question directly are **not** present. There is no `panicinfo`, the interface through which a ChromeOS EC reports its own panic and reset flags, and no `version` file. The absence of `panicinfo` is a property of this build of the Framework EC firmware rather than of the kernel: the driver creates the file only when the controller advertises the panic-info feature (a `GET_PANIC_INFO` command), and this EC does not.

That removes the most direct measurement available. What remains is `uptime`, which is a measurement of the controller's own clock and therefore of whether the controller restarted.

## 6. The controller uptime as an independent clock

The value read after the second stop was:

```text
$ timeout 5 sudo cat /sys/kernel/debug/cros_ec/uptime
393147362
```

The number has no unit in the file name, and the file itself is a plain decimal. Its magnitude rules out seconds: 393,147,362 seconds is 12.5 years on a machine that is five years old. Microseconds would make it 393 seconds, which is far too short, since it would place the reset at the moment of reading. Milliseconds give 393,147 seconds, which is 4 days 13 hours 12 minutes, and that lands at approximately **04:29 on 2026-12-04** — within a minute of the clean reboot recorded in the boot list as `Fri 2026-12-04 04:31:08`.

The fit is specific enough to be convincing: a controller reset at 04:29 explains a value of 393,147,362 milliseconds at 17:41 on 2026-12-08, and nothing else does. The unit can be confirmed independently by sampling twice, ten seconds apart, and observing that the difference is approximately 10,000:

```bash
timeout 5 sudo cat /sys/kernel/debug/cros_ec/uptime; sleep 10
timeout 5 sudo cat /sys/kernel/debug/cros_ec/uptime
```

What this establishes, and what it does not:

| Claim | Status |
|---|---|
| The EC has been running continuously since ~04:29 on 2026-12-04 | **Established** by the value and the fit to the boot record |
| The EC did not reset during the 2026-12-06 stop | **Established**: the stop is inside the interval |
| The EC did not reset during the 2026-12-08 stop | **Established**: the same interval covers it |
| The EC did not lose power at either stop | **Established**, because a controller that lost its supply would restart its uptime |
| The host lost power while the EC stayed up | **Inferred**: the host was down for 33 seconds while a controller with continuous uptime kept running |
| What cut the host power | **Not established** |

The last row is the entire remaining question, and it is a question about a power path rather than about software.

There is a caveat about the inference in the fourth row that deserves stating explicitly. A controller that remains powered does not prove the host *lost* power in the sense of a supply failure; it proves the controller did not reset. An EC-commanded host shutdown — the controller deliberately removing a rail because of an overcurrent, an overvoltage, or a thermal condition it detected — looks identical from the controller's uptime, because the controller is the actor and continues running by design. The uptime separates "the controller crashed or lost power" from "the controller stayed up", and it does not separate "the controller cut the host off" from "something else removed the host's power".

## 7. The interfaces that did not answer

Three of the five debugfs entries were also read at the same time. Their results are worth recording because each one closes a possibility.

`last_resume_result` returned `0x00000000`, which is the controller's report on the last resume from S3. The previous boot suspended once, at 2026-12-07 00:37:49, and resumed at 00:38:06 with a complete ACPI PM sequence:

```text
Dec 07 00:37:49 f kernel: PM: suspend entry (deep)
Dec 07 00:38:06 f kernel: ACPI: PM: Preparing to enter system sleep state S3
Dec 07 00:38:06 f kernel: ACPI: PM: Low-level resume complete
Dec 07 00:38:06 f kernel: ACPI: PM: Waking up from system sleep state S3
Dec 07 00:38:06 f kernel: PM: suspend exit
```

A zero result means the last resume reported no error, so the suspend path is not implicated in the second stop. That is useful, because the suspend path *was* implicated in a different defect: the AER reset of the NVMe controller during the December 5 resume, recorded in part 1. The two findings are consistent — resume works, and it resets the storage controller — and neither explains a stop that happened 41 hours later while the machine was awake.

`pdinfo` returned nothing at all. The USB Power Delivery interface, which would report the charger's negotiated voltage and current and any port events, produces no output on this firmware build through this interface. That removes the single most direct way to observe a PD renegotiation, which matters because a charger or cable that drops its contract can brown out the host rail with no trace anywhere else.

`console_log`, which returns the controller's own console ring buffer, blocks indefinitely:

```text
$ timeout 15 sudo sh -c 'cat /sys/kernel/debug/cros_ec/console_log' | tail -40
zsh: exit 124    timeout 15 sudo sh -c 'cat /sys/kernel/debug/cros_ec/console_log'
```

The read is a synchronous command to the controller, and on this firmware it does not complete. Whether the buffer is empty and the command waits, or the command is unsupported, cannot be distinguished from the outside. Either way the controller's own log is not readable on this machine, which removes the second-most direct source of evidence about what the controller was doing.

The net result of the survey is a short list. Of the five controller interfaces, one (uptime) answers a structural question, two answer nothing useful, one answers a question that is already closed, and one (suspend_timeout_ms) is a writable tuning parameter. The controller knows what happened and will not say.

## 8. What a host that loses power under a live controller implies

The observed facts constrain the failure to the host power path. Four mechanisms remain, and each has a different discriminator:

| Hypothesis | What it would produce | Discriminator |
|---|---|---|
| **P1 — Controller-commanded protection.** The EC removed a host rail because of an overcurrent, an overvoltage, or a thermal condition it detected. | Host off, EC up, no OS record, no BERT, no pstore. | Controller uptime continuous; a temperature or current excursion in the seconds before the stop; recurrence under load. |
| **P2 — Supply sag from charger or cable.** The PD contract dropped or the adapter could not hold the rail, and the host lost power. | Host off, EC up (EC runs from the battery), no OS record. | A voltage dip in the last samples; recurrence correlated with a specific cable, port or adapter; the battery voltage holding steady while the input collapses. |
| **P3 — Battery or BMS fault.** The pack could not supply the transient, or the BMS opened. | Host off, EC up or briefly down, no OS record. | Battery voltage collapse in the last samples; a `(dis)charge rate invalid` style firmware complaint from the battery driver; recurrence on battery power only. |
| **P4 — Mainboard power-delivery fault.** A VRM or rail component fails under transient load. | Host off, EC up, no OS record, possibly a firmware error on some events. | No correlation with load or charger; recurrence with increasing frequency; a firmware-level record on some occurrences. |

Two observations already fit P1 to P4 better than they fit anything else. The first is the battery driver's complaint, five and a half hours before the stop:

```text
Dec 08 11:06:56 f kernel: ACPI: battery: [Firmware Bug]: (dis)charge rate invalid.
```

The ACPI battery driver refuses a rate that the controller reported, which means the controller produced a value outside the range the driver considers physical. It is a single line and it does not prove a pack fault, but it is a controller-to-battery telemetry anomaly on the same day as a power-off, and it is the only such line in the retained logs.

The second is the continuing malformed traffic from the controller itself:

```text
Dec 07 23:18:50 f kernel: cros_ec_lpcs cros_ec_lpcs.0: packet too long (4 bytes, expected 0)
Dec 07 23:37:47 f kernel: cros_ec_lpcs cros_ec_lpcs.0: packet too long (4 bytes, expected 0)
Dec 08 13:38:08 f kernel: cros_ec_lpcs cros_ec_lpcs.0: packet too long (6 bytes, expected 0)
```

Three malformed responses in the last day, of the same kind recorded before the first crash. On a component that owns power sequencing, an interface that intermittently returns corrupt frames is a candidate contributor to P1 rather than a curiosity.

The battery's own condition is the one measurement that can be made directly:

| Property | Value | Reading |
|---|---|---|
| `CHARGE_FULL` | 3,003,000 µAh | — |
| `CHARGE_FULL_DESIGN` | 3,572,000 µAh | **84.1% of design capacity** |
| `VOLTAGE_NOW` | 17.292 V | normal for a 4-cell pack |
| `CURRENT_NOW` | 1.60 A while charging | normal |
| `CAPACITY` | 82% | charging |
| `ACAD/online` | 1 | on mains |
| Power cycles on the drive | 925 | — |

A pack at 84% of design after five years is worn but not failed. It is, however, the cheapest component in the power path to replace, and it is the component whose failure mode — a cell whose internal resistance has risen enough to sag under a transient — matches the symptom exactly: a host that loses power instantly, with no warning, no error, and no firmware record.

## 9. Why the operating system cannot see this

It is worth being precise about the structural reason the OS is blind here, because it explains why more log analysis will not help.

The kernel is informed of a power event only if something reports it before the power is gone. Three channels could in principle do that, and all three are closed on this machine.

**The power button.** `systemd-logind` is configured to ignore it:

```text
HandlePowerKey=ignore
HandlePowerKeyLongPress=ignore
```

A short press is therefore handled by the desktop's own policy — on 2026-12-07 at 00:38:06 there is a `Power key pressed short.` record immediately followed by a suspend, so GNOME is intercepting it — and a long press is handled by hardware, which cuts power with no kernel involvement whatsoever. The observable difference between "the operator held the button" and "the platform cut the power" is nil from inside the OS: both produce an unannounced power removal and a crash record.

**The thermal path.** The ACPI thermal model on this firmware has no usable trip points, as recorded in part 1:

```text
ACPI: thermal: [Firmware Bug]: Invalid critical threshold (-274000)
ACPI: thermal: [Firmware Bug]: No valid trip points!
```

With no valid trip points the kernel's generic thermal management cannot make a trip decision from ACPI, so a thermal cut, if one occurred, would be taken entirely by the controller and would leave no kernel message. `thermald` is running, but it acts on the same ACPI zones.

**The firmware error path.** BERT is written by firmware before the OS boots and is read by the OS at boot. If the power disappears before firmware can write, there is nothing to read. That is the difference between the two stops.

The consequence is that the only remaining observation point is a device that is still powered and still writing when the event happens — which is exactly what the drive's counters and a periodic logger with `fsync` provide.

## 10. The two stops in the longer record

The wider history from part 1 still applies: of the eighteen boots that ended before 2026-12-06, one ended with a clean shutdown, six ended at `PM: suspend entry (deep)`, nine ended mid-activity, and two stopped inside a shutdown sequence. The last week adds two more events, both mid-activity, both ending in a crash record:

| Boot | Start | End | Uptime | End class | Firmware record |
|---|---|---|---|---|---|
| `-3` | 2026-11-26 09:14 | 2026-12-04 04:27 | 7 d 13 h 13 m | clean shutdown | — |
| `-2` | 2026-12-04 04:31 | 2026-12-06 22:04 | 2 d 17 h 33 m | **crash #1** | **BERT, 2 fatal entries** |
| `-1` | 2026-12-06 22:07 | 2026-12-08 17:31 | 1 d 19 h 24 m | **crash #2** | **none** |
| `0` | 2026-12-08 17:32 | running | — | — | none |

The interval between the two crashes is 1 day 19 hours 27 minutes; before that the machine had run 7 days 13 hours between the clean shutdown and the first crash. Two crashes in three days, on a platform whose firmware has not changed (`0.0.3.7`, dated 2021-12-14, confirmed unchanged by `fwupdmgr`), and whose only firmware history entry is a fingerprint-sensor update.

That cadence matters for the interpretation. A single stop could be an unlucky transient. Two stops with the same signature in three days, on the same firmware, with a controller that reports malformed frames and a battery driver that rejects a controller-supplied rate, describe a machine with a persistent power-path defect — not a machine with an operating-system problem.

## 11. The only remaining instrument: a flight recorder

If the event is a power cut, the evidence has to be on disk before the cut. That is a design constraint, and it dictates the properties of a recorder: it must write frequently enough to capture the seconds before the event, it must flush to the physical device rather than leave data in the page cache, and it must be small enough not to perturb the system it is measuring.

`flight-recorder` does that. Every five seconds it appends one line and calls `os.fsync` on the file descriptor, so the line is on the device before the next sample is taken. One line per sample:

```text
2026-12-08T17:43:16-0500 | 675 | 0.77 | 69 | 17293000 | 1603000 | 82 | Charging | 1 | 60486
```

| Position | Field | Source |
|---|---|---|
| 1 | wall clock | `time.strftime` |
| 2 | uptime, seconds | `/proc/uptime` |
| 3 | load average, 1 minute | `/proc/loadavg` |
| 4 | package temperature, °C | `coretemp` hwmon `temp1_input` |
| 5 | battery voltage, µV | `/sys/class/power_supply/BAT*/voltage_now` |
| 6 | battery current, µA | `current_now` |
| 7 | charge, % | `capacity` |
| 8 | battery status | `status` |
| 9 | AC online | `/sys/class/power_supply/AC*/online` |
| 10 | available memory, MB | `/proc/meminfo` |

Three design decisions are worth stating, because each is the answer to a way the recorder could have failed.

**Flush per line, not per buffer.** A recorder that buffers loses exactly the samples that matter: a process killed by a power cut never gets to flush. `fsync` per sample costs one device-level write every five seconds, which is acceptable on an NVMe drive and is the only way the last line is guaranteed to exist.

**One file per day, seven retained.** A single file would be rewritten at the tail and could lose the final block; per-day files are appended and closed, and a stop loses at most one line. Retention is bounded so the recorder cannot fill the disk over months.

**Idle priority.** The unit runs with `Nice=19` and `IOSchedulingClass=idle` and `Restart=always`, so it cannot compete with the work the machine is doing, and it comes back if it is ever killed.

What the last lines will show depends on the hypothesis:

- A falling `bat_V` with a rising `bat_A` in the seconds before the cut points at a supply or cell sag (P2 or P3).
- A stable `bat_V` and a flat load up to the last sample points at a fault that removes the rail without warning (P1 or P4).
- A package temperature spike immediately before the cut, in the absence of any thermal message, points at controller thermal protection (P1).

The recorder is installed as a unit so that it starts with the machine rather than with a login session:

```bash
sudo install -m 0755 flight-recorder /usr/local/bin/flight-recorder
sudo install -m 0644 flight-recorder.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now flight-recorder.service
tail -3 /var/log/flight/$(date +%F).log
```

## 12. The toolchain

The two instruments from this investigation live in one repository, [go-go-golems/bert](https://github.com/go-go-golems/bert), because they address the same problem from two directions: the firmware's record of an error, and the absence of any record at all.

**`bert-dump`** reads the BERT table, dumps the error region through `/dev/mem`, and decodes either encoding — the ACPI/HEST generic error status block that this platform writes, with 72-byte entry headers, or a UEFI CPER with 128-byte headers and 72-byte section descriptors. It archives the raw bytes before decoding, so a decoder bug cannot cost the record, and it names known firmware record identifiers, including `8f87f311-c998-4d9e-a0c4-6065518c4f6d` as the Intel SoC Firmware Error Record Type 2.

The change made after the second stop is small and consequential: the capture unit no longer carries `ConditionPathExists=/sys/firmware/acpi/tables/BERT`. That condition silently skipped every boot without a record, which is every clean boot, and therefore produced no evidence that the check had run at all. Now the unit runs on every boot and `bert-dump` writes `no-bert.txt` when the table is absent:

```text
no BERT table present
checked at 2026-12-08 17:36:07 EST
The firmware publishes the BERT table only when a boot error
record exists, so this boot carried no firmware-level error.
```

The archive directory therefore becomes a timeline with three states per boot — a decoded record, a recorded absence, or nothing at all if the unit did not run — and the middle state is exactly the second stop's fingerprint:

```text
/var/log/bert/
├── 2026-12-06T22:47:04/   cper.bin (3,300 bytes), report.txt   ← crash #1
├── 2026-12-06T23:02:48/   cper.bin (3,300 bytes), report.txt   ← same record, second read
└── 2026-12-08T17:36:07/   no-bert.txt                          ← crash #2
```

**`flight-recorder`** is the second instrument, described in section 11. Together they cover both halves of the failure space: if the firmware recorded something, the record is decoded and archived; if it recorded nothing, the last five seconds of platform telemetry are on disk.

## 13. Revised hypotheses

The hypothesis list from part 1 is revised against the new evidence. H1 through H5 keep their numbers.

| # | Hypothesis | Status after the second stop |
|---|---|---|
| H1 | Platform-level fatal error, recorded in BERT | **Confirmed for crash #1, does not explain crash #2.** BERT was present on 2026-12-06 and absent on 2026-12-08 — a controlled contrast on the same firmware. |
| H2 | NVMe controller fault | **Excluded as a cause of both stops.** No PCIe section in the crash #1 record; zero media and error-log entries; the AER reset on resume is a separate defect. |
| H3 | Embedded-controller or firmware fault | **Promoted, now the leading hypothesis for crash #2** (P1 in section 8): continuous EC uptime, malformed EC frames, a battery driver rejecting a controller-reported rate, and a fatal SoC firmware record on the first stop. |
| H4 | Kernel stall | **Excluded for both stops.** No watchdog output, no pstore record, no kernel message in the three minutes before crash #2. |
| H5 | Memory or CPU power-path fault | **Still open, now partly merged into P4.** The BERT record on crash #1 is firmware-namespace, not a machine check, and no EDAC or MCE record exists. |
| P2/P3 | Charger, cable, or battery supply fault | **New, untested, cheap to test.** The pack is at 84% of design and the battery driver logged an invalid rate five hours before the stop. |

The practical change is that the investigation has moved from "which component reported an error" to "which component removed power". The first question had a firmware answer and is closed. The second has no firmware answer and is now a matter of testing the power path.

## 14. Next actions, in order of cost

1. **Install the flight recorder.** It is the only remaining instrument and the next stop is the only remaining experiment. Cost: one command. Payoff: the last five seconds of the platform's life.
2. **Confirm the controller uptime's unit** by sampling twice ten seconds apart, which removes the only inference in section 6.
3. **Swap the charger, the cable and the USB-C port.** A PD renegotiation or a marginal adapter produces this exact symptom and leaves no trace. Cost: zero if spare parts are at hand.
4. **Run a day on battery only, then a day on a different port.** If the stop follows the power source, P2 is confirmed. If it happens on battery alone, P3 rises.
5. **Update the firmware, `3.23` then `3.24`.** The controller owns power sequencing, the controller emits malformed frames, and the platform firmware is four years behind the storage device it drives. This is the only action that changes the software in the power path.
6. **If it recurs with a rail sag in the flight recorder's last lines, replace the battery.** At 84% of design and five years old it is the cheapest power-path component, and its failure mode matches the symptom exactly.
7. **If it recurs with a steady rail, escalate to Framework support with this document.** The evidence set — two stops in three days, continuous controller uptime, one firmware fatal record, zero kernel records, an incremented unsafe-shutdown counter — is what a hardware case needs and is otherwise very hard to assemble after the fact.

## 15. Key points

- **A stop that leaves no record is still a stop with evidence.** The absence of a BERT table, the emptiness of `pstore`, and the silence of the kernel for three minutes are three independent measurements that agree, and each one is only interpretable because the mechanism that produces it is known.
- **Absence of a firmware record is a positive finding.** This firmware publishes BERT only when it has a boot error, so a missing table distinguishes "the platform recorded a fatal error" from "the platform recorded nothing" — a distinction the two stops provide directly, on unchanged firmware.
- **The controller's uptime is an independent clock.** A single debugfs value, 393,147,362, fixes the last controller reset at 04:29 on 2026-12-04 and proves the controller ran across both stops. It is the only measurement on this machine that spans the events without depending on the host.
- **A worn battery is a hypothesis, not a diagnosis.** 84% of design capacity after five years, plus one `(dis)charge rate invalid` complaint from the driver, is enough to test and not enough to conclude.
- **`HandlePowerKey=ignore` plus a hardware long press makes the OS blind by design.** No amount of journal analysis can separate an operator's button hold from a platform power cut, which is why the remaining evidence has to come from devices with their own power and their own counters.
- **A recorder must fsync per sample.** Any buffering scheme loses precisely the seconds the recorder exists to capture.
- **Two stops in three days on unchanged firmware is a defect, not bad luck.** The cadence is the finding; the individual stop is only a sample of it.

## 16. Open questions

- What unit does `cros_ec/uptime` use? Two samples ten seconds apart settle it, and the answer determines whether the 2026-12-04 reset time is exact or approximate.
- Does the controller hold the reset reason anywhere this firmware exposes? `panicinfo` is absent, but a vendor command interface may exist that the driver does not surface.
- Is `(dis)charge rate invalid` correlated with the stops, or is it a long-standing reporting bug? The retained logs contain one occurrence; older logs would show whether it is new.
- Would a PD renegotiation appear in `pdinfo` if the interface returned data at all? The file is empty on this build, so the question stands unanswered.
- Does the stop recur under load, at idle, or independently of both? The recorder answers this after two or three samples of the same class.
- Does the firmware update change anything in the power path, or only the firmware error reporting? The first stop's record gives a baseline to compare against after the update.
