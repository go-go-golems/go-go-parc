---
title: "Framework Laptop 13 crash forensics: reading a hard hang from journald, ext4, SMART and the BERT table"
aliases:
  - Laptop crash 2026-12-06
  - Framework 11th Gen hard hang forensics
  - What stopped at 22:04:31
tags: [project, forensics, linux, hardware, journald, nvme, acpi, systemd]
type: project
status: active
created: 2026-12-06
machine: Framework Laptop 13 (11th Gen Intel Core i7-1165G7)
os: Ubuntu 24.04, kernel 6.8.0-151-generic
firmware: "INSYDE 03.07 (2021-12-14), EC/CSME via fwupd device 0.0.3.7"
storage: WD_BLACK SN7100 2TB (NVMe 2.0, firmware 7615M0WD)
tool: https://github.com/go-go-golems/bert
---

# A laptop that stopped at 22:04:31

On 2026-12-06 the Framework Laptop 13 that runs this work stopped without shutting down. It came back up two minutes and fifty-one seconds later. The question posed was direct — *why did this machine reboot or crash?* — and the honest answer has two parts. The first part is certain and can be demonstrated from four independent artifacts: the machine did **not** reboot, it **stopped**, and the stop produced a firmware-level error record that the kernel counted but declined to print. The second part is not certain: the logs identify the *class* of event and the devices that are worth suspecting, but they do not name the component, because the only artifact that could name it is a 3,300-byte binary record in a firmware-reserved page that the operating system never decoded.

This report is a worked example of reading a hard hang on a Linux system. Section 1 states what evidence a stopped machine can leave behind and why each artifact exists; a reader who understands that can reconstruct the investigation on a different machine without the commands. Section 2 walks the incident's timeline with the exact timestamps. Sections 3, 4 and 5 read the four proofs — the `wtmp` boot record, the journal tail, the ext4 and FAT recovery messages, and the BERT table — and section 5 decodes the BERT header field by field. Sections 6 and 7 examine the two hardware subsystems that other evidence implicates: the NVMe drive and the embedded controller. Section 8 sets the incident inside a four-month crash history that includes a second, better-documented failure mode. Section 9 separates what the evidence excludes from what it merely fails to support, and section 10 turns the result into ranked hypotheses with a discriminating test for each. Sections 11 and 12 describe the instrumentation this machine lacks and a triage procedure for the next event, and sections 13 and 14 close with the key points and the open questions.

> [!summary]
> - **A stopped machine leaves four independent traces, and all four agree.** `wtmp` has a boot record with no matching shutdown record (so `last -x` prints `crash`); the journal ends mid-write at `22:04:31.515` with none of the `systemd-shutdown` → `Journal stopped` sequence that a clean halt produces; the next boot found `corrupted or uncleanly shut down` journal files, an ext4 journal to recover on `/dev/nvme0n1p2`, an orphan-present feature flag, and a dirty bit on the EFI FAT; and the firmware had written a BERT record that the kernel reported as `BERT: Total records found: 1`.
> - **The BERT table is 48 bytes of header pointing at a 3,300-byte error region at physical address `0x45165018`.** The kernel skips printing records above a fixed size limit (1,024 bytes), so the record was counted and discarded: `BERT: [Hardware Error]: Skipped 1 error records`. The section type GUID inside that region is what would name the failing component, and it was never read.
> - **The drive is healthy and the kernel was not obviously at fault.** SMART reports `PASSED`, `Critical Warning: 0x00`, `Media and Data Integrity Errors: 0`, `Error Information Log Entries: 0`, 1% of rated endurance used. But the drive has `Unsafe Shutdowns: 48` against 1,379 power-on hours, and on a different date the same controller was reset by PCIe AER during an S3 resume (`nvme nvme0: resetting controller due to AER`, `Identify namespace failed (-4)`).
> - **This machine has crashed repeatedly, and nothing was configured to capture it.** Eleven of the eighteen boots that ended before this one show no completed shutdown sequence, including one (2026-11-06) whose final entries are a kernel soft lockup in the RCU expedited grace-period path. `kernel.panic`, `kernel.hardlockup_panic`, `kernel.hung_task_panic` and `kernel.panic_on_oops` are all `0`, `kdump-tools` is not installed, and `/sys/fs/pstore` was empty — so a panic, a hard lockup and a firmware-level stop all produce the same observable signature: a machine that sits there until someone holds the power button.
> - **Resolved after publication (section 15).** The region was still readable at 22:47 and decodes
>   as two `fatal` entries of type *Firmware Error Record Reference*, each an Intel **SoC**
>   **Firmware Error Record Type 2** (`8f87f311-c998-4d9e-a0c4-6065518c4f6d`). The platform blamed
>   firmware, not the drive, the link, the CPU or the kernel.

## 1. What a stopped machine leaves behind

A Linux system has exactly three ways to stop, and each one writes a different set of durable records. Knowing which record belongs to which path is the whole method; without that mapping, a reader looking at a silently truncated log cannot tell a crash from a log-rotation artifact.

**A clean shutdown** is the only path that leaves a *shutdown record* in the login accounting database. The `systemd-update-utmp` units write a `BOOT_TIME` record to `/var/log/wtmp` when the system starts and a `RUN_LVL` record when the runlevel changes or the system goes down; `last` decodes a runlevel of 0 or 6 as `shutdown system down`. `last -x` prints `crash` for any boot record that has no matching shutdown record, which is why that single word is stronger evidence than anything in the journal: it is derived from the pairing of two records, not from the absence of one. The shutdown itself also announces itself in the journal, because `systemd-shutdown` is a separate process that takes over from PID 1 and its very first act is to say so:

```text
Dec 04 04:27:34 f systemd-shutdown[1]: Syncing filesystems and block devices.
Dec 04 04:27:34 f systemd-shutdown[1]: Sending SIGTERM to remaining processes...
Dec 04 04:27:34 f systemd-journald[697]: Received SIGTERM from PID 1 (systemd-shutdow).
Dec 04 04:27:34 f dnsmasq[3096]: exiting on receipt of SIGTERM
Dec 04 04:27:34 f systemd-journald[697]: Journal stopped
```

Those five lines are from the last *clean* reboot of this machine, three days before the incident. `Journal stopped` is the closing marker: `systemd-journald` writes it as its final act, after it has been told to terminate. A boot whose journal lacks that marker ended without journald being asked to stop.

**A kernel fault** — a panic, an oops with `panic_on_oops=1`, a hard lockup with `hardlockup_panic=1` — produces a message that the kernel tries to persist through a `pstore` backend. On this machine the backend is `efi_pstore`, which stores the dump in a UEFI variable:

```text
Dec 06 22:07:22 f kernel: pstore: Registered efi_pstore as persistent store backend
Dec 06 22:07:22 f systemd[1]: systemd-pstore.service - Platform Persistent Storage Archival was skipped because of an unmet condition check (ConditionDirectoryNotEmpty=/sys/fs/pstore).
```

The second line is the important one. `systemd-pstore` only starts when `/sys/fs/pstore` is non-empty, and on this boot it declined to start, which means the directory was empty: no kernel message of any kind had been preserved across the stop. That is not conclusive on its own, because `efi_pstore` can only record a panic if the firmware accepts a variable write at panic time, and a panic in an early or memory-corrupting context often cannot complete that write. It is nevertheless a real observation: whatever happened at 22:04:31 left no kernel-side message that survived.

**A platform-level stop** — a fatal machine check, a PCIe fatal error escalated to firmware, a watchdog reset, or an unrecoverable error inside the embedded controller — is handled before or outside the operating system's error paths. Linux never gets to print. The firmware, however, is *required* to report such events on the next boot, and it does so through the ACPI **BERT** table (Boot Error Record Table), which contains a pointer to a UEFI CPER (Common Platform Error Record) describing what the platform observed in the previous boot. This machine has no ACPI ERST (Error Record Serialization Table) in its kernel log, so BERT is the only firmware-to-OS error channel available.

The four artifacts and what each one can establish:

| Artifact | Produced by | Establishes | Does not establish |
|---|---|---|---|
| `wtmp` boot/shutdown pairing | `systemd-update-utmp` | Whether the previous boot ended with a shutdown record | The cause, or the exact time |
| Journal tail continuity | `systemd-journald` | The last durable second of system activity | Anything that was not yet flushed |
| `systemd-shutdown` / `Journal stopped` | `systemd-shutdown` | That a shutdown was *started* and completed | Nothing if absent from the log |
| ext4 journal recovery, FAT dirty bit | `systemd-fsck` at next boot | That filesystems were mounted read-write and never unmounted | Which component failed |
| `pstore` entry | `efi_pstore` / `ramoops` | The text of a panic or oops | A hang, or a panic that could not write |
| BERT record | Platform firmware at POST | That the firmware saw a hardware error | Which device, until the CPER is decoded |
| NVMe `Unsafe Shutdowns` | Drive controller | Lifetime count of power cuts that the host did not announce | When, or why |
| PCIe AER counters | Root complex | Link-level errors, per device | Higher-level consequences |

The method that follows from this table is to establish the *exit path* first — clean, kernel fault, or platform stop — and only then to look for a cause. Doing it in the other order is what produces the common failure of investigation: reading a truncated log, finding nothing unusual in the last few lines, and concluding "nothing crashed". A truncated log is not evidence of no crash; it is evidence of an unclean stop, and the search for a cause has to move to the artifacts the operating system does not control.

The figure below is the decision structure this report follows.

```mermaid
flowchart TD
    S["Running system"] --> A["Shutdown requested"]
    S --> B["Kernel fault:<br/>panic, oops, hard lockup"]
    S --> C["Platform-level fault:<br/>fatal MCE, PCIe fatal, EC, watchdog"]

    A --> A1["systemd-shutdown messages<br/>+ 'Journal stopped'<br/>+ wtmp shutdown record<br/>+ filesystems clean"]

    B --> B1["panic=0, hardlockup_panic=0<br/>= machine hangs<br/>until manual power cut"]
    B --> B2["pstore record, if the<br/>firmware accepts the write"]

    C --> C1["no kernel output at all"]
    C --> C2["firmware writes a CPER<br/>into the BERT error region"]
    C --> C3["filesystems dirty<br/>journal 'uncleanly shut down'<br/>wtmp 'crash'"]

    B1 --> C3
    C2 --> C3
```

The observed evidence on 2026-12-06 is exactly the set `C1 + C2 + C3` with `B2` absent: no kernel output, a firmware error record, and filesystems left dirty. That is the signature of a platform-level stop. The rest of this report defends that reading and then asks what the platform stopped for.

## 2. The incident

The machine that stopped is a Framework Laptop 13 with an 11th Gen Intel Core i7-1165G7, 62 GB of RAM, and a WD_BLACK SN7100 2 TB NVMe drive, running Ubuntu 24.04 on kernel 6.8.0-151-generic. The kernel command line already carries five workarounds, which is itself a piece of history:

```text
BOOT_IMAGE=/vmlinuz-6.8.0-151-generic root=/dev/mapper/ubuntu--vg-ubuntu--lv ro quiet splash
module_blacklist=hid_sensor_hub nvme.noacpi=1 mem_sleep_default=deep loglevel=6
nvme_core.default_ps_max_latency_us=0 i915.enable_psr=0 vt.handoff=7
```

`nvme.noacpi=1` disables the driver's ACPI BIOS quirks — the module description is literally `disable acpi bios quirks` — which are the platform hooks by which firmware can force the controller onto the simple-suspend path. `nvme_core.default_ps_max_latency_us=0` tells the driver to accept no autonomous power-state exit latency at all, which disables APST and keeps the controller in operational power state 0. `i915.enable_psr=0` disables panel self-refresh. `mem_sleep_default=deep` selects S3 instead of `s2idle`, and `module_blacklist=hid_sensor_hub` keeps an Intel sensor HID driver out of the boot. Each of those is a documented response to a specific class of hang, and someone configured all of them deliberately.

The boot that ended has this shape:

| Field | Value |
|---|---|
| Boot started | 2026-12-04 04:31:08 EST |
| Boot ended | 2026-12-06 22:04:31 EST |
| Duration | 2 days, 17 hours, 33 minutes |
| S3 cycles during the boot | 1 entry, 1 exit (both journaled at 2026-12-05 06:54:32) |
| Last journal entry | `22:04:31.515853487` |
| Journal file last synced | 22:05 |
| Next boot (POST) | 2026-12-06 22:07:22 |
| Blackout | 2 minutes 51 seconds |

The system was awake and working when it stopped. The final entries are a Docker container lifecycle, repeating on a sixty-second period:

```text
Dec 06 22:03:31 f systemd[1]: Started docker-6647db01….scope - libcontainer container 6647db01….
Dec 06 22:03:31 f systemd[1]: docker-6647db01….scope: Deactivated successfully.
Dec 06 22:04:31 f containerd[2830]: … msg="loading plugin \"io.containerd.event.v1.publisher\"" … pid=2119183
Dec 06 22:04:31 f systemd[1]: Started docker-6647db01….scope - libcontainer container 6647db01….
Dec 06 22:04:31 f systemd[1]: docker-6647db01….scope: Deactivated successfully.
Dec 06 22:04:31 f containerd[2830]: … msg="shim disconnected" id=6647db01…
Dec 06 22:04:31 f containerd[2830]: … msg="cleaning up after shim disconnected" id=6647db01…
Dec 06 22:04:31 f containerd[2830]: … msg="cleanup warnings …" pid=2119233 …
Dec 06 22:04:31 f systemd[1]: var-lib-docker-overlay2-5253969d….mount: Deactivated successfully.
```

Nothing in that is abnormal, and nothing in it is a precursor. The container `6647db01` is `fortress-server`, which is in a `Restarting (1)` loop — it starts, exits with status 1, and is retried, roughly every sixty seconds. That loop writes about forty-eight journal lines per minute and is the reason the last minutes of this journal look busy; it is worth naming once so that a future reader does not mistake the churn for a symptom. It is not the cause: the loop had been running for weeks.

The load average three minutes after boot was 1.12, memory use was 4.1 GB of 62 GB with no swap in use, and the battery reported `fully-charged` at 46.3 Wh with the charger connected. There was no memory pressure and no battery exhaustion.

## 3. The four proofs that this was a stop, not a reboot

The first proof is the login accounting database. `last -x` prints one line per boot record, and the previous boot's session lines carry the word `crash` instead of a duration:

```text
runlevel (to lvl 5)   6.8.0-151-generi Fri Dec  4 04:31 - 22:07 (2+17:36)
reboot   system boot  6.8.0-151-generi Fri Dec  4 04:31   still running
manuel   :0           :0               Fri Dec  4 04:32 - crash (2+17:34)
manuel   seat0        login screen     Fri Dec  4 04:32 - crash (2+17:34)
```

Contrast with the same command's record of the previous reboot, which is paired correctly:

```text
reboot   system boot  6.8.0-151-generi Sun Dec  6 22:07   still running
reboot   system boot  6.8.0-151-generi Fri Dec  4 04:31   still running
shutdown system down  6.8.0-151-generi Fri Dec  4 04:27 - 04:31  (00:03)
```

The second proof is the journal's own continuity. Reading the boot that ended directly out of its journal file — including the file that `journald` renamed after finding it corrupt — the last record is the container teardown shown above, at `22:04:31.515853487`. There is no `systemd-shutdown`, no `Sending SIGTERM to remaining processes`, no `Journal stopped`, and no service being stopped for shutdown anywhere in the preceding hours. The journal stops in the middle of a routine sequence, not at a boundary.

The third proof is what the next boot found on disk:

```text
Dec 06 22:07:22 f systemd-journald[693]: File /var/log/journal/6e089193…/system.journal corrupted or uncleanly shut down, renaming and replacing.
Dec 06 22:07:22 f systemd-fsck[999]: /dev/nvme0n1p2: recovering journal
Dec 06 22:07:22 f systemd-fsck[999]: /dev/nvme0n1p2 primary superblock features different from backup, check forced.
Dec 06 22:07:22 f systemd-fsck[999]: /dev/nvme0n1p2: Feature orphan_present is set but orphan file is clean.
Dec 06 22:07:22 f systemd-fsck[999]: CLEARED.
Dec 06 22:07:22 f systemd-fsck[1000]: fsck.fat 4.2 (2021-01-31)
Dec 06 22:07:22 f systemd-fsck[1000]: There are differences between boot sector and its backup.
Dec 06 22:07:22 f systemd-fsck[1000]:   65:01/00
Dec 06 22:07:22 f systemd-fsck[1000]:  Not automatically fixing this.
Dec 06 22:07:22 f systemd-fsck[1000]: Dirty bit is set. Fs was not properly unmounted and some data may be corrupt.
Dec 06 22:07:22 f systemd-fsck[1000]:  Automatically removing dirty bit.
```

The fourth proof is the firmware's own record, which section 5 decodes:

```text
Dec 06 22:07:22 f kernel: ACPI: BERT 0x0000000045B6F000 000030 (v01 INSYDE TGL-ULT  00000001 ACPI 00040000)
Dec 06 22:07:22 f kernel: ACPI: Reserving BERT table memory at [mem 0x45b6f000-0x45b6f02f]
Dec 06 22:07:22 f kernel: BERT: [Hardware Error]: Skipped 1 error records
Dec 06 22:07:22 f kernel: BERT: Total records found: 1
```

Four artifacts, four different subsystems (login accounting, journald, the filesystem layer, and firmware), all describing the same event from different angles. This is the level of agreement that makes a conclusion safe: no single one of them is decisive, but they cannot all be wrong in the same direction.

## 4. What the filesystem layer recorded, and why it matters

The fsck output deserves a slower reading than it usually gets, because every line in it is a consequence of the machine dying at a particular point in the write path.

**`primary superblock features different from backup, check forced`** is the reason `fsck` ran at all. ext4 keeps compatible-feature bits in the primary superblock and a backup copy in each block group; when the two disagree, the kernel sets the filesystem state to "needs check" and `e2fsck` treats it as a forced check rather than a routine boot check. On this filesystem the primary and backup feature sets had diverged, so the boot took the full check path.

**`Feature orphan_present is set but orphan file is clean` → `CLEARED.`** is the ext4 orphan-file mechanism doing its job. When the kernel is about to delete an inode that still has blocks attached, it records the inode in the orphan file *before* unlinking, so that a crash in the middle leaves a list of inodes whose blocks must be freed. The flag being set with a clean orphan file means the filesystem was in the middle of an orphan-list operation when the power went away, and there was nothing left to clean up. `CLEARED.` is `e2fsck` removing the stale flag.

**`recovering journal`** on `/dev/nvme0n1p2` is the ordinary ext4 journal replay. On this machine the root filesystem is an LVM logical volume (`/dev/mapper/ubuntu--vg-ubuntu--lv`, mounted as `dm-1`), and `nvme0n1p2` is the separate `/boot` filesystem; both were mounted read-write and neither was unmounted, so both needed recovery.

**`Dirty bit is set. Fs was not properly unmounted`** on the EFI system partition is the clearest single sentence in the whole boot log. VFAT records "mounted but not unmounted" in the high bit of the `FAT[1]` entry, and that bit is only cleared by a clean unmount. The FAT filesystem on this partition is mounted read-write at boot, so the dirty bit is set from early boot and cleared at shutdown. A set dirty bit therefore says: this partition was mounted read-write, and then power was removed. The byte-level line above it, `65:01/00`, is the boot-sector-versus-backup difference at offset 65 — the `BS_DrvNum`/reserved byte — which `fsck.fat` reports but declines to fix, and which is unrelated to the crash.

One caution about timestamps. The journal file that contains the crash was renamed to `system@00066202864a6f7e-….journal~` with an mtime of 22:05, while the last entry inside it is at `22:04:31.515`. The mtime is the last time `journald` mapped the file through `msync`, and with an unmodified `journald.conf` the default `SyncIntervalSec` is five minutes. The gap is consistent with either a periodic sync shortly after the last entry or a few seconds of lost writes. The defensible statement is therefore: the last durable system activity is `22:04:31.5`, and the stop occurred some time before the next POST at `22:07:22`, most likely within that minute.

## 5. Reading the BERT table byte by byte

> **Corrected in section 15.** The region on this machine is an ACPI/HEST generic error
> status block, not a UEFI CPER, and it was decoded after publication. The CPER layout
> below applies to CPER-form regions only; section 15 gives the actual structure.

The BERT table is 48 bytes, and its dump repays a careful reading because it converts "the firmware saw an error" into a physical address that a decoder can follow.

```text
00000000: 4245 5254 3000 0000 01f8 494e 5359 4445  BERT0.....INSYDE
00000010: 5447 4c2d 554c 5400 0100 0000 4143 5049  TGL-ULT.....ACPI
00000020: 0000 0400 e40c 0000 1850 1645 0000 0000  .........P.E....
```

The first 36 bytes are the standard ACPI table header:

| Offset | Length | Bytes | Meaning |
|---|---|---|---|
| `0x00` | 4 | `42 45 52 54` | Signature `BERT` |
| `0x04` | 4 | `30 00 00 00` | Table length `0x30` = 48 bytes |
| `0x08` | 1 | `01` | Revision 1 |
| `0x09` | 1 | `f8` | Checksum; the bytes of the table sum to zero mod 256 |
| `0x0A` | 6 | `49 4e 53 59 44 45` | OEM ID `INSYDE` |
| `0x10` | 8 | `54 47 4c 2d 55 4c 54 00` | OEM table ID `TGL-ULT` (Tiger Lake ULT) |
| `0x18` | 4 | `01 00 00 00` | OEM revision 1 |
| `0x1C` | 4 | `41 43 50 49` | Creator ID `ACPI` |
| `0x20` | 4 | `00 00 04 00` | Creator revision `0x00040000` |

The BERT-specific fields follow at `0x24`:

| Offset | Length | Bytes | Meaning |
|---|---|---|---|
| `0x24` | 4 | `e4 0c 00 00` | Boot error region length `0x0ce4` = 3,300 bytes |
| `0x28` | 8 | `18 50 16 45 00 00 00 00` | Boot error region address `0x0000000045165018` |

The address falls inside the firmware-reserved range that the kernel's e820 map reports as reserved (`0x434af000`–`0x452fefff`), which is what makes the mechanism work: the platform owns that page, writes the CPER into it before the panic or reset completes, and the operating system maps it read-only at boot to read what the firmware left.

The kernel message `BERT: Total records found: 1` with `Skipped 1 error records` is not a failure to find the record; it is a deliberate refusal to print it. `drivers/acpi/apei/bert.c` walks the firmware generic error status block, and for each record it calls a printer that only emits a decoded section list when the record fits within a fixed message budget (1,024 bytes). A 3,300-byte region exceeds that budget, so the printer returns without printing and the caller counts it:

```c
/* drivers/acpi/apei/bert.c, paraphrased structure */
for (each record in the boot error region) {
    if (bert_show_error_record(estatus))     /* too large, or undecodable */
        skipped++;
}
if (printed + skipped)
    pr_info(HW_ERR "Total records found: %d\n", printed + skipped);
```

The consequence for diagnosis is precise: the operating system knows a record exists, knows where it is, and does not know what it says. The information was never in the journal and never will be; it has to be read out of the firmware region and parsed as a UEFI CPER.

A CPER record has a 128-byte header followed by one or more 72-byte section descriptors. The fields that matter for triage are the error severity and the section type GUID:

| CPER header field | Offset | Length | Values |
|---|---|---|---|
| Signature | 0 | 4 | `CPER` |
| Revision | 4 | 2 | |
| Section count | 10 | 2 | |
| **Error severity** | 12 | 4 | 0 recoverable, 1 fatal, 2 corrected, 3 informational |
| Validation bits | 16 | 4 | |
| **Record length** | 20 | 4 | must equal 3,300 here |
| Timestamp | 24 | 8 | BKF format |
| Platform ID | 32 | 16 | GUID |
| Partition ID | 48 | 16 | GUID |
| Creator ID | 64 | 16 | GUID |
| Notification type | 80 | 16 | GUID |
| Record ID | 96 | 8 | |
| Flags | 104 | 4 | |
| Persistence info | 108 | 8 | |
| Reserved | 116 | 12 | |
| Section descriptors | 128 | N × 72 | one per section, in the order they appear |

| Section type GUID | Meaning |
|---|---|
| `9876CCAD-47B4-4BDB-B65E-16F193C4F3DB` | Processor generic |
| `DC3EA0B0-A144-4797-B95B-53FA242B6E1D` | IA32/x64 processor (machine check) |
| `A5BC1114-6F64-4EDE-B863-3E83ED7C83B1` | Platform memory |
| `D995E954-BBC1-430F-AD91-B44DCB3C6F35` | PCIe |
| `81212A96-09ED-4996-9471-8D729C8E69ED` | Firmware error record |

A 40-line reader is enough to turn the region into a verdict, and it does not need any of the `rasdaemon` machinery:

```python
# read 3300 bytes from physical 0x45165018, then:
import struct, uuid
buf = open('/tmp/bert-cper.bin', 'rb').read()
assert buf[0:4] == b'CPER'
sev, = struct.unpack_from('<I', buf, 12)
rlen, = struct.unpack_from('<I', buf, 20)
count, = struct.unpack_from('<H', buf, 10)
print('severity', {0:'recoverable',1:'fatal',2:'corrected',3:'informational'}[sev],
      'length', rlen, 'sections', count)
off, i = 128, 0
while i < count:
    sec_off, sec_len = struct.unpack_from('<II', buf, off)
    guid = uuid.UUID(bytes_le=buf[off+16:off+32])
    sec_sev, = struct.unpack_from('<I', buf, off+48)
    print(i, 'section at', sec_off, 'len', sec_len, 'type', guid, 'severity', sec_sev)
    off += 72
    i += 1
```

Reading physical memory at `0x45165018` requires `CONFIG_STRICT_DEVMEM` to permit it, which the stock Ubuntu kernel restricts; a `dd` from `/dev/mem` may return `Operation not permitted` for a reserved page. That is the reason this report cannot go further than it does, and it belongs in the "what to do differently" list rather than in the conclusion: the record is 3,300 bytes of well-specified, decodable data that was available until the next POST, three minutes later, and then lost when that boot overwrote the region.

## 6. The storage device

The drive is a WD_BLACK SN7100 2 TB, NVMe 2.0, firmware `7615M0WD`. The boot log shows it as a host-memory-buffer device:

```text
Dec 06 22:07:22 f kernel: nvme nvme0: pci function 0000:01:00.0
Dec 06 22:07:22 f kernel: nvme nvme0: allocated 32 MiB host memory buffer.
Dec 06 22:07:22 f kernel: nvme nvme0: 8/0/0 default/read/poll queues
```

The 32 MiB host memory buffer is the controller asking for system RAM to hold its address-translation structures. That is the design of a DRAM-less drive, and it has one diagnostic consequence that matters here: the mapping tables live in host memory, so a controller reset discards the cached translation state and the namespace has to be re-identified. This is exactly what the December 5 log shows.

SMART reports the drive as healthy in every field that indicates media health:

```text
SMART overall-health self-assessment test result: PASSED

Critical Warning:                   0x00
Temperature:                        50 Celsius
Available Spare:                    100%
Percentage Used:                    1%
Data Units Written:                 63,887,962 [32.7 TB]
Power Cycles:                       923
Power On Hours:                     1,379
Unsafe Shutdowns:                   48
Media and Data Integrity Errors:    0
Error Information Log Entries:      0
Warning  Comp. Temperature Time:    0
Critical  Comp. Temperature Time:   0
Temperature Sensor 1:               63 Celsius
Temperature Sensor 2:               52 Celsius

Error Information (NVMe Log 0x01, 16 of 256 entries)
No Errors Logged
```

Three of those numbers carry information that the rest of the investigation cannot provide elsewhere.

`Unsafe Shutdowns: 48` is the controller's own count of power removals it did not receive advance notice of. The host is expected to signal an imminent power loss with the Shutdown Notification bit before the rail drops; a counter increment means the drive saw power disappear with that bit clear. Forty-eight across 1,379 power-on hours is a high ratio for a machine that is shut down deliberately most of the time, and it is the only independent, cumulative confirmation that this system loses power without warning repeatedly. It is a lifetime counter, so it is an upper bound on crash-like events since the drive was installed, not a per-incident record.

`Media and Data Integrity Errors: 0` together with `Error Information Log Entries: 0` establishes that the NAND, the FTL and the host interface have produced no media-level fault. Whatever happened on December 5 did not corrupt data and did not log a drive-side error, which means the AER reset was a link-level event rather than a storage-level failure.

`Temperature: 50 Celsius` with `Temperature Sensor 1: 63` was measured at 22:30, forty minutes after a cold boot, and the two warning/critical composite temperature counters are zero for the lifetime of the drive. No thermal throttling or thermal shutdown has ever been recorded by the controller.

The December 5 event is the one place where this drive's behaviour intersects with a system-level failure, and its context is decisive:

```text
Dec 05 06:54:32 f kernel: ACPI: PM: Preparing to enter system sleep state S3
Dec 05 06:54:32 f kernel: ACPI: EC: event blocked
Dec 05 06:54:32 f kernel: ACPI: EC: EC stopped
Dec 05 06:54:32 f kernel: ACPI: PM: Saving platform NVS memory
Dec 05 06:54:32 f kernel: smpboot: CPU 7 is now offline
Dec 05 06:54:32 f kernel: ACPI: PM: Low-level resume complete
Dec 05 06:54:32 f kernel: ACPI: EC: EC started
Dec 05 06:54:32 f kernel: ACPI: PM: Restoring platform NVS memory
Dec 05 06:54:32 f kernel: ACPI: PM: Waking up from system sleep state S3
Dec 05 06:54:32 f kernel: ACPI: EC: event unblocked
Dec 05 06:54:32 f kernel: nvme nvme0: resetting controller due to AER
Dec 05 06:54:32 f kernel: nvme nvme0: Identify namespace failed (-4)
Dec 05 06:54:32 f kernel: nvme nvme0: 8/0/0 default/read/poll queues
Dec 05 06:54:32 f thermal thermal_zone5: failed to read out thermal zone (-61)
```

Every line carries the same timestamp because the suspend-entry messages were written after the clock was restored, so the sequence reads as a single second even though the suspend itself happened hours earlier. The order matters: the drive was reset by AER *during or immediately after resume from S3*, the namespace identification failed with `-4` (`-EINTR`), and the controller was re-initialised with a fresh set of queues. In the same second the ACPI thermal zone failed to read with `-61` (`-ENODATA`), meaning the EC was not yet answering thermal queries.

This is a concrete statement about the platform: the S3 resume path on this machine does not restore every device to a working state, and the NVMe controller is one of the devices affected. It is not proof that the December 6 stop was an NVMe event — the December 6 stop happened while the system was awake, four days and one suspend later — but it removes the assumption that the storage path is reliable across power-state transitions.

The power-state table also explains why the kernel command line contains `nvme_core.default_ps_max_latency_us=0`:

```text
Supported Power States
St Op     Max   Active     Idle   RL RT WL WT  Ent_Lat  Ex_Lat
 0 +     4.60W    4.60W       -    0  0  0  0        0       0
 1 +     3.00W    3.00W       -    0  0  0  0        0       0
 2 +     2.50W    2.50W       -    0  0  0  0        0       0
 3 -   0.0200W       -        -    3  3  3  3     2000    3000
 4 -   0.0050W       -        -    4  4  4  4     4000   12000
 5 -   0.0030W       -        -    5  5  5  5   176000   25000
```

States 3, 4 and 5 are non-operational and autonomous: the controller enters them on its own after an idle timeout, and the exit latency reaches 25 ms in state 5, with an entry latency of 176 ms. A host that tolerates 0 microseconds of exit latency never permits those transitions, so the drive stays in state 0 at 4.60 W. The workaround is active on this machine and has been throughout the incident.

## 7. The platform: embedded controller, thermal tables, and firmware age

Three separate pieces of evidence point at the platform layer rather than at the operating system.

The first is the embedded controller communication channel. The Framework 13 exposes its EC through `cros_ec_lpcs`, and the same channel has produced malformed responses repeatedly:

```text
Dec 05 19:38:25 f kernel: cros_ec_lpcs cros_ec_lpcs.0: packet too long (64512 bytes, expected 24)
Dec 05 22:58:05 f kernel: cros_ec_lpcs cros_ec_lpcs.0: packet too long (35973 bytes, expected 24)
Dec 06 12:09:07 f kernel: cros_ec_lpcs cros_ec_lpcs.0: packet too long (4 bytes, expected 0)
Dec 06 22:07:32 f kernel: cros_ec_lpcs cros_ec_lpcs.0: packet too long (4 bytes, expected 0)
```

A length of 64,512 or 35,973 bytes where the protocol specifies 24 is not a slow response; it is a corrupted response, where the length field or the data path delivered a value that cannot be a valid frame. On the same platform the USB Power Delivery charger driver failed to probe at boot with `-71` (`-EPROTO`):

```text
Dec 06 22:07:23 f kernel: cros-usbpd-charger: probe of cros-usbpd-charger.2.auto failed with error -71
```

`-EPROTO` on a probe means the protocol exchange with the EC did not complete. Taken with the malformed packets, this describes an EC interface that intermittently fails to answer correctly, and the EC is the component that owns thermal control, power sequencing and the suspend/resume handshake on this platform.

The second is the ACPI thermal model, which is declared but unusable:

```text
Dec 06 22:07:22 f kernel: ACPI: thermal: [Firmware Bug]: Invalid critical threshold (-274000)
Dec 06 22:07:22 f kernel: ACPI: thermal: [Firmware Bug]: No valid trip points!
Dec 06 22:07:22 f kernel: ACPI: thermal: [Firmware Bug]: No valid trip points!
Dec 05 06:54:32 f kernel: thermal thermal_zone5: failed to read out thermal zone (-61)
```

A critical threshold of `-274000` (in tenths of a degree: −27,400 °C) with no valid trip points means the ACPI thermal zones have no usable limits, so the kernel's generic thermal management cannot make a trip decision from them. On this platform thermal protection therefore rests entirely on the EC. A thermal emergency stop would leave no kernel message at all — no `Critical temperature reached`, no trip — which is one of the candidate explanations for a silent stop.

The third is firmware age relative to the components it must drive:

| Component | Installed | Notes |
|---|---|---|
| System firmware | `0.0.3.7`, i.e. BIOS 03.07, dated 2021-12-14 | `DMI: Framework Laptop/FRANBMCP0B, BIOS 03.07 12/14/2021` |
| Later releases | 3.20 (2024-06-25), then 3.23 → 3.24 (2025-09-25) | 3.24 is a multi-part update: 3.23 first, then 3.24; downgrade below 3.20 is blocked |
| CPU microcode | `0x000000be`, i7-1165G7 | reported by `fwupdmgr` |
| SSD firmware | `7615M0WD` | updatable through fwupd |
| UEFI dbx | `20230501` | revocation database |
| TPM | Nuvoton NPCT75x, `7.2.2.0` | |

The drive was released well after the firmware on this machine was built. A 2021 platform firmware driving a 2024-generation NVMe controller, with an EC that returns malformed frames and a broken ACPI thermal model, is a combination where the operating system has almost no leverage: the parts of the platform that would normally report a fatal condition are the parts with evidence of malfunction. `fwupdmgr` also reports one unrelated oddity worth noting for completeness: the BootGuard configuration is marked `Provisioned with a leaked private key`, which is the status fwupd reports for platforms fused with a BootGuard key that was published after the 2023 leak. It has no bearing on this incident and would only matter for measured boot and remote attestation.

## 8. The four-month history

The persistent journal contains 19 boot records back to 2026-07-31, of which 18 have ended. Classifying the end of each one by its last durable entries produces a distribution that changes how the December 6 event should be read: it is not a one-off.

| Boot | Start | End | Last journal entries | Reading |
|---|---|---|---|---|
| `-18` | 07-31 14:32 | 08-09 19:53 | GDM/X session messages | abrupt |
| `-17` | 08-09 19:57 | 08-23 01:50 | GDM/X session messages | abrupt |
| `-16` | 08-23 12:51 | 09-13 20:02 | `thermald terminating on user request`, unmounting a Docker netns | shutdown in progress |
| `-15` | 09-13 20:04 | 09-15 00:27 | `sshd … Failed password` | abrupt |
| `-14` | 09-15 18:05 | 09-16 22:47 | `PM: suspend entry (deep)` | boot ends in suspend |
| `-13` | 09-20 14:05 | 09-21 16:54 | `PM: suspend entry (deep)` | boot ends in suspend |
| `-12` | 09-24 21:32 | 09-28 21:41 | `PM: suspend entry (deep)` | boot ends in suspend |
| `-11` | 10-01 21:29 | 10-18 11:40 | `PM: suspend entry (deep)` | boot ends in suspend |
| `-10` | 10-18 16:05 | 10-24 10:47 | `Starting systemd-suspend.service` | boot ends in suspend |
| `-9` | 10-24 23:50 | 10-25 01:29 | `dockerd … ignoring event` | abrupt |
| `-8` | 10-25 01:31 | 10-28 15:11 | `containerd … cleanup warnings` | abrupt |
| `-7` | 10-28 15:34 | 11-04 21:30 | kernel audit record | abrupt |
| `-6` | 11-05 10:03 | 11-06 17:25 | **`watchdog: BUG: soft lockup - CPU#3 stuck for 75s`** | kernel lockup, then power cut |
| `-5` | 11-06 17:28 | 11-07 20:46 | `PM: suspend entry (deep)` | boot ends in suspend |
| `-4` | 11-08 18:02 | 11-19 03:35 | `Unmounted snap-chromium-3569.mount` | shutdown in progress |
| `-3` | 11-19 11:00 | 11-26 01:39 | kernel audit record | abrupt |
| `-2` | 11-26 09:14 | 12-04 04:27 | `Journal stopped` | **clean shutdown** |
| `-1` | 12-04 04:31 | 12-06 22:04 | `containerd … cleanup warnings` | **abrupt: this incident** |

The distribution is the finding. One clean shutdown in four months. Six boots that end exactly at `PM: suspend entry (deep)` — which means the machine suspended and the next boot began from power-on, not from resume, so either the resume failed and the machine was held off, or the power was removed while suspended; the logs cannot distinguish those two, and both are abnormal for a machine that is expected to resume. Nine boots that end mid-activity, and two that stop in the middle of a shutdown sequence: a shutdown that had started and whose completion was never recorded, either because it was interrupted or because its final entries were lost.

Three of the abrupt endings deserve separate attention: two that share the December incident's shape, and one that carries a full kernel diagnostic.

`-15` ends at 2026-09-15 00:27:02 and `-9` at 2026-10-25 01:29:06, both in the small hours, and `-3` at 2026-11-26 01:39:07 — the same shape as the December incident: a healthy system, a routine last line, no shutdown. The intervals between these events are irregular: October 25 → October 28 (3 days), October 28 → November 4 (7 days), November 4 → November 6 (2 days), November 6 → November 26 (20 days), November 26 → December 6 (10 days).

`-6` is the one case with a full diagnostic, and it establishes a second failure mode — a kernel-level stall that was observed and logged but not recovered:

```text
Nov 06 17:25:13 f kernel: watchdog: BUG: soft lockup - CPU#3 stuck for 75s! [kworker/3:1:750541]
Nov 06 17:25:13 f kernel: Workqueue: rcu_gp wait_rcu_exp_gp
Nov 06 17:25:13 f kernel: RIP: 0010:smp_call_function_single+0xb0/0x160
Nov 06 17:25:13 f kernel: Call Trace:
Nov 06 17:25:13 f kernel:  __sync_rcu_exp_select_node_cpus+0x266/0x4a0
Nov 06 17:25:13 f kernel:  sync_rcu_exp_select_cpus+0x1e2/0x480
Nov 06 17:25:13 f kernel:  wait_rcu_exp_gp+0x13/0x30
Nov 06 17:25:13 f kernel:  process_one_work+0x184/0x3a0
Nov 06 17:25:13 f kernel:  worker_thread+0x18b/0x330
```

A worker thread on the `rcu_gp` workqueue was selecting CPUs for an expedited grace period and issued an inter-processor call to CPU 6, then spun in `smp_call_function_single` waiting for that CPU to acknowledge. The CPU being called was not servicing interrupts, so the call never completed; after 75 seconds the NMI watchdog declared a soft lockup on CPU 3. The second stack trace in the same dump shows what triggered the whole sequence from userspace:

```text
Nov 06 17:25:13 f kernel:  smp_call_function_many+0x14/0x30
Nov 06 17:25:13 f kernel:  clock_was_set+0x1e3/0x2c0
Nov 06 17:25:13 f kernel:  timekeeping_inject_offset+0x1f9/0x230
Nov 06 17:25:13 f kernel:  do_adjtimex+0x116/0x360
Nov 06 17:25:13 f kernel:  __do_sys_clock_adjtime+0x9e/0x140
```

`clock_adjtime` is the system call made by NTP clients — here `chronyd` or `systemd-timesyncd` — to slew or step the clock. A step calls `timekeeping_inject_offset`, which calls `clock_was_set`, which sends an inter-processor interrupt to every CPU to resynchronise timer hardware, which requires the expedited RCU grace period whose worker then hangs. The kernel was tainted with `O` (out-of-tree modules, here `vboxdrv`, `vboxnetflt` and `vboxnetadp`), `E` (unsigned module), `W` (warning already seen) and `L` (soft lockup). The reboot followed three minutes later at 17:28:42 — the same three-minute signature as December 6.

That the machine also ran both `i915` and `xe` (two Intel GPU drivers loaded simultaneously, visible in the same module list) is a second piece of taint worth knowing about, though nothing in the stack implicates it.

The value of `-6` for December 6 is methodological rather than causal. It shows that when this machine has a kernel-level problem, it says so, writes a full stack, and the machine stays hung until someone holds the power button, because `kernel.panic` is 0. The December 6 log contains nothing of that kind. Either the December 6 event produced no kernel output at all, or it produced output that was never written to disk.

## 9. What the evidence excludes

A hypothesis list is only useful if it is trimmed first. The following can be set aside, each with the reason.

**Memory exhaustion.** `OOM killer disabled` appears only in the suspend path; there is no `Out of memory: Kill process` anywhere in the boot, and the machine had 58 GB available with 8 GB of unused swap. Load average at the time of the stop was consistent with the container loop and nothing more.

**Disk full or filesystem fault.** fsck recovered the journal without finding a single inode, bitmap or directory error, `CLEARED.` was the only repair, and SMART shows no media error and one percent of endurance used.

**A requested reboot.** There is no `systemctl reboot`, no `shutdown`, no `Power key pressed` line from `systemd-logind`, and no `systemd-shutdown` anywhere in the six hours before the stop. A reboot requested by a process or by the power button would have produced a shutdown sequence and a `wtmp` shutdown record.

**A suspend or resume failure on December 6.** The boot had exactly one suspend entry and one suspend exit, both journaled on December 5 at 06:54:32. The December 6 stop happened while the machine was awake and writing to disk.

**A CPU thermal trip that the kernel could see.** No `Critical temperature reached`, no thermal zone trip, no `thermal_sys` trip message in the boot. This excludes a *kernel-visible* trip; it does not exclude a trip taken by the EC, because the ACPI thermal zones on this firmware have no valid trip points at all and would report nothing if the EC decided to cut power.

**A clean shutdown that lost its log.** Excluded by the `wtmp` pairing, by the dirty filesystems, and by journald's own verdict of `corrupted or uncleanly shut down`.

What the evidence does not exclude is anything that stops the machine without giving the operating system a chance to write: a fatal machine check, a PCIe fatal error escalated to firmware, a platform watchdog, an EC-initiated power event, or a kernel hang severe enough that no CPU could reach the printk path.

## 10. Ranked hypotheses and the test for each

The hypotheses below are ordered by how much of the evidence they account for, not by how likely they feel. Each carries a test that would move it, and each test is cheap.

**H1 — A platform-level fatal error, recorded in the BERT region.** This accounts for every observation without extra assumptions: no kernel output (the error was handled below the OS), a firmware CPER (the platform recorded it), dirty filesystems (power removed), and a healthy drive (the drive was not the failing component). Test: decode the CPER's error severity and section type GUID (section 5). A `fatal` severity with an IA32/x64 processor or PCIe section would confirm it and name the subsystem. The record is overwritten at the next POST, so this test is only available until the next boot.

**H2 — The NVMe controller stuck in a way the host could not recover.** Supported by the AER reset during S3 resume on December 5 and by 48 unsafe shutdowns. Weakened by SMART's zero media and error-log counts, and by the fact that a stuck controller normally produces `nvme nvme0: I/O … timeout, aborting` or `controller is down` messages, of which there are none. Test: read the PCIe AER counters for `0000:01:00.0` and its root port on each boot, since a link-training or replay error count that grows across boots localises the failure to that link:

```bash
for d in /sys/bus/pci/devices/*/aer_dev_correctable; do
  echo "== $d"; paste <(cut -d' ' -f1 "$d") <(cut -d' ' -f2 "$d")
done
```

**H3 — An embedded-controller fault.** Supported by malformed EC frames (`packet too long (64512 bytes, expected 24)`), a `-EPROTO` charger probe, a broken ACPI thermal model, and the EC's ownership of power sequencing and resume. An EC that hangs during an idle power-state transition produces exactly the observed signature: no OS output, dirty disks, a firmware record. Test: this is the hypothesis a BIOS/EC update addresses, and the update is available (3.23 → 3.24). A second test is to log EC telemetry continuously, which the platform exposes through `cros_ec_debugfs`.

**H4 — A kernel stall that escalated to a full freeze.** Supported by the November 6 precedent, which shows the machine can produce a soft lockup in the RCU expedited path from an NTP clock step and then hang indefinitely. Weakened by the absence of any watchdog output on December 6 and by the fact that a soft lockup always prints before hanging. Test: enable netconsole and `kernel.hardlockup_panic=1`, then wait. If a lockup recurs, the console output arrives on another machine in real time.

**H5 — A failing component on the memory or CPU power path.** No evidence either way. `rasdaemon` is not installed, no EDAC or MCE record exists in any retained log, and the BERT section type is unknown. Test: install `rasdaemon`, let it collect, and decode the BERT record when it appears.

Two secondary observations deserve to be recorded because they are cheap to act on and independent of the outcome: the container `fortress-server` has been in a restart loop for weeks, and the boot that ended wrote 109,653 journal lines in 2 days 17 hours, about 28 per minute, of which the loop is the largest contributor in quiet periods; and the machine has been running BIOS 03.07 since 2021 while its storage device is four years newer.

## 11. The instrumentation this machine is missing

The December 6 event was undiagnosable for a specific and fixable reason: nothing on this machine is configured to capture a stop. Each of the following is a single setting, and together they convert "the machine hung" into "here is the stack".

**Panic policy.** All four panic controls are at zero:

```text
kernel.panic = 0
kernel.hardlockup_panic = 0
kernel.hung_task_panic = 0
kernel.panic_on_oops = 0
```

With `kernel.panic = 0`, a panic does not reboot; the machine waits forever. That is why every event on this machine looks the same from the outside — a machine that sits there until a human intervenes — and it is why no reboot-time capture path is ever exercised. A reboot after panic is what allows a second machine, or the same machine on its next boot, to receive the dump.

**A crash kernel.** `kdump-tools` is not installed (`kdump-config` is not found), so there is no reserved crash kernel and no `vmcore` will ever be written.

**A persistent store.** `efi_pstore` is registered, and `/sys/fs/pstore` is empty, and `systemd-pstore` skips archival because of it. On platforms with ACPI ERST this is a stronger path, but this firmware exposes none.

**Journal sync interval.** `/etc/systemd/journald.conf` is the stock file with an empty `[Journal]` section, so `SyncIntervalSec` is five minutes. Reducing it narrows the window of lost entries, at the cost of more frequent `fsync` calls:

```ini
[Journal]
SyncIntervalSec=15s
```

**Out-of-band console.** No netconsole is configured. This is the only mechanism that survives a hang, because the kernel writes to the network before it can write to disk:

```text
# /etc/modprobe.d/netconsole.conf
options netconsole netconsole=6666@10.0.0.5/eth0,6666@10.0.0.9/00:11:22:33:44:55
```

A minimal set that covers all three exit paths would be: `kernel.panic=30`, `kernel.hardlockup_panic=1`, `kernel.hung_task_panic=1` with `kernel.hung_task_timeout_secs=120`, `kdump-tools` installed and tested, and netconsole pointed at a machine that stays up. The tradeoff is explicit: with these settings the machine reboots instead of waiting, and a hung machine stops being a silent machine.

## 12. A triage procedure for the next event

The order matters, because some artifacts are destroyed by the next boot and others are cumulative.

1. **Do not reboot before copying the BERT region.** It is overwritten at the next POST. If the machine is still up, `sudo cat /sys/firmware/acpi/tables/BERT | xxd` gives the pointer, and the 3,300 bytes at that address are the only record that names the failing component.
2. **Read the exit path from `last -x`, not from the journal.** `crash` versus a shutdown record is a paired observation and is not affected by log flush timing.
3. **Read the journal tail of the previous boot before the journal rotates.** `journalctl -b -1 -n 50`, then `journalctl -b -1 -o short-iso | tail -1` for the last durable timestamp. Cross-check the tail against `--list-boots` to see whether the boot ended at a suspend boundary.
4. **Read the next boot for the filesystem verdict.** `uncleanly shut down`, `recovering journal`, `orphan_present` and the FAT `Dirty bit is set` together prove the filesystem was live and never unmounted.
5. **Read `/sys/fs/pstore` and the `systemd-pstore` unit state.** An empty directory with a skipped unit is a fact about the capture path, not about the event.
6. **Read SMART last, and read the counters that accumulate.** `Unsafe Shutdowns`, `Power Cycles` and `Error Information Log Entries` are cumulative and survive reboots; `Temperature` is a point sample and is only meaningful when read at the failure.
7. **Read the PCIe AER counters.** They are per-device and cumulative, and they are the cheapest way to detect a link that misbehaves intermittently.

The one thing this procedure deliberately does not do first is read the last fifty journal lines and look for something unusual. That reading is what produces the wrong conclusion, because the interesting entries in an unclean stop are the ones that are missing.

## 13. Key points

- **A reboot leaves a shutdown record; a stop does not.** The `systemd-shutdown` → `Journal stopped` sequence and the `wtmp` boot/shutdown pairing are two independent tests of the same fact, and either one alone is enough to reject the word "reboot".
- **Filesystem recovery messages are evidence about the *timing* of the stop, not about its cause.** `orphan_present`, `recovering journal` and the FAT dirty bit prove the system was mounted read-write up to the moment of loss; nothing more.
- **The BERT table converts an unexplained stop into an address.** Forty-eight bytes of header contained a 3,300-byte CPER at `0x45165018`, and the kernel printed the count instead of the contents because the record exceeds its 1,024-byte message budget. The device name was in that region and was lost at the next boot.
- **`Skipped N error records` is a size limit, not a decode failure.** It is worth knowing before concluding that the firmware record is unreadable.
- **A healthy media can coexist with an unhealthy link.** Zero media errors and zero error-log entries coexist with an AER controller reset during S3 resume and 48 lifetime unsafe shutdowns. The link and the media are different failure domains with different counters.
- **`kernel.panic=0` erases the difference between a panic and a hang.** On this machine both produce a silent stop and a manual power cut, which is why four months of events are indistinguishable from the logs.
- **One clean shutdown among the 18 boots that ended before this one is the headline.** The individual incident is less informative than the distribution: this machine has a recurring failure mode, not an unlucky night.
- **A 2021 firmware on a 2024 drive, with an EC that returns malformed frames and an ACPI thermal model with no trip points, is the layer where the remaining uncertainty sits.** The operating system cannot report a fault that the platform handles below it.

## 14. Open questions

- What is the `Error Severity` and the section type GUID of the CPER at `0x45165018`? One read before the next POST would rank H1 against H2 and H3 decisively.
- Do the PCIe AER correctable counters for `0000:01:00.0` grow across boots? If they do, the NVMe link is retraining under load and H2 rises.
- Does the EC framing error rate correlate with idle periods, with suspend/resume cycles, or with the crash timestamps?
- Would BIOS 3.23 → 3.24 change the S3 resume path enough to stop resetting the NVMe controller? The December 5 AER reset is reproducible in principle: suspend, resume, read `dmesg`.
- Is the `fortress-server` restart loop — one container start and exit per minute, continuously — worth removing for reasons of log quality alone? At 109,653 lines per 2.7 days it is a large share of the journal, and it keeps the machine out of deep idle states.
- Did the November 6 RCU stall and the December 6 stop share a trigger? The November event followed an NTP clock step; the December event produced no output at all, so the two can only be compared by timing and platform state.

## 15. Correction and resolution: the record was read after all

This section supersedes one claim in the report above. Section 5 concluded that the firmware's error record was unreadable and would be lost at the next POST. Both halves of that were wrong. The record survived, it was read at 22:47 on the same evening, and it identifies the failure class.

**Why the first attempt failed.** The decoder was written against the UEFI CPER layout — a 128-byte header beginning with the ASCII signature `CPER` — and the region does not begin with that signature. The region on this platform is an **ACPI/HEST generic error status block**: a 20-byte header followed by entries whose headers are 72 bytes. The kernel reads it in exactly that form, which is why `drivers/acpi/apei/bert.c` could count the record while my CPER parser could not. Section 5's CPER field and GUID tables remain correct for CPER-form regions; they simply do not describe this one.

**The region, exactly.** The status block declares `data_length` 3280, and the entries fill it with no padding and no slack:

| Offset | Size | Part |
|---|---|---|
| `0x000` | 20 | status block: `block_status` 0, `data_length` 3280, `error_severity` **1 (fatal)** |
| `0x014` | 72 | entry 1 header: `81212a96-09ed-4996-9471-8d729c8e69ed`, fatal, revision `0x0300`, payload 2592 |
| `0x05c` | 2592 | entry 1 payload |
| `0xa7c` | 72 | entry 2 header: same section type, fatal, payload 544 |
| `0xac4` | 544 | entry 2 payload |
| | **3300** | the whole region: 20 + 2664 + 616 |

That the four parts sum to the region length to the byte is the check that fixes the entry header at 72 bytes. A 64-byte header — the size implied by the base ACPI field list alone — leaves 8 unexplained bytes before the second entry and makes entry 1's declared payload overrun its own boundary. The first version of the tool assumed 64 and manufactured a spurious third section out of zero padding.

**What the two entries say.** Both carry section type `Firmware Error Record Reference`, both are `fatal`, and both payloads begin with the same 32-byte preamble:

| Payload offset | Field | Value |
|---|---|---|
| `+0x00` | firmware record type | `2` |
| `+0x01` | firmware record revision | `2` |
| `+0x02` | reserved | 14 zero bytes |
| `+0x10` | firmware record identifier | `8f87f311-c998-4d9e-a0c4-6065518c4f6d` |

That GUID is Intel's **SoC Firmware Error Record Type 2**. It is the identifier Windows reports through WHEA as `FirmwareRecordExt` with an error source of `SocFirmwareType2`, and it appears in `0x124` bugcheck buckets named `LKD_0x124_7_GenuineIntel_FIRMWARE_{8f87f311-…}`. The same record shape that stops this laptop is the one that produces WHEA-driven bugchecks on Windows; it is a firmware-originated fatal error, not a processor machine check, a PCIe error or a memory error.

**The record belongs to this incident.** Boots `-4` through `-1` print no `BERT` line at all, so the region was empty when boot `-1` started on 2026-12-04. The only event between that read and the 22:07:22 POST is the stop at 22:04:31. The record therefore describes the December 6 event and nothing earlier.

**What this settles.** Section 10 ranked five hypotheses. The decoded record resolves three of them:

- **H1, a platform-level fatal error recorded in the BERT region: confirmed.** Severity is `fatal`, the record exists, and it was written by the platform rather than by the kernel.
- **H3, an embedded-controller or firmware fault: promoted.** The record is an SoC firmware error record, which is the firmware's own namespace rather than a CPU or bus namespace. The EC framing errors, the `-EPROTO` charger probe and the broken ACPI thermal model are now consistent with a firmware layer that both misbehaves and reports its own failures.
- **H2, the NVMe controller, and H4, a kernel stall: excluded as causes.** There is no PCIe section and no processor section. The platform did not blame the drive, the link or the CPU, and the drive independently reports zero media and zero error-log entries. The AER reset during the December 5 S3 resume remains a real defect worth its own investigation, but it is not this stop.

The practical consequence is narrow and concrete: the only lever that acts on a fatal SoC firmware error is firmware. The machine runs BIOS 03.07 dated 2021-12-14 while 3.23 and 3.24 exist for this platform, and 3.24 is a multi-part update that requires 3.23 first.

**What is still unknown.** The bodies of the two payloads are vendor data. Entry 1 holds about 880 bytes of dense fields; entry 2 holds a repeating 80-byte block, each block carrying three 8-byte tagged fields (`0x2407`, `0x2403`, `0x2402`). Naming the specific SoC subsystem inside those bytes needs INSYDE or Intel documentation that is not public. The record class, not the payload, is what changed the diagnosis.

**Tooling.** The decoder, the boot-time capture unit and the record layout are at [go-go-golems/bert](https://github.com/go-go-golems/bert). `bert-dump` reads the BERT table, dumps the region through `/dev/mem`, decodes either encoding, archives the raw bytes before decoding, and prints the payload plus any ASCII runs inside it. `bert-capture.service` runs it as a oneshot unit before `multi-user.target` on every boot, so the next event is archived at the POST that follows it, whether or not the machine can be brought back up manually in time.
