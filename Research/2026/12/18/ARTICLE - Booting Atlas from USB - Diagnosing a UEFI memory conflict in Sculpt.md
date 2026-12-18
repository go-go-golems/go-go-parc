---
title: "Booting Atlas from USB — Diagnosing a UEFI memory conflict in Sculpt"
aliases: [Atlas UEFI boot, Sculpt USB boot investigation]
tags: [article, genode, sculpt, uefi, bootloaders, qemu]
type: article
status: active
created: 2026-12-18
repo: /home/manuel/code/wesen/2026-12-15--genode-falkon-sel4
tickets: [GENODE-020]
---

# Booting Atlas from USB — Diagnosing a UEFI memory conflict in Sculpt

GRUB announced that it was booting `Genode on base-hw` and the display stopped changing. The same desktop had already run in QEMU. Even the same disk file, presented as removable USB storage, could reach the browser under a different firmware. What had the successful boots established, and how much of the failing path had actually executed?

The answer required one new diagnostic line, three ELF program headers and a comparison of two physical address intervals. The failing image asked the loader to place a segment over 32 KiB of memory reserved in the boot-time map. Relinking the outer bootstrap at a different address produced a working UEFI guest. The desktop applications in the two installed images have identical hashes.

> [!summary]
> - OVMF started the removable-media boot entry and GRUB ran. The original failure occurred in Bender before the Genode kernel started.
> - Enabling serial fallback exposed the conflict. Moving the bootstrap from 2 MiB to 10 MiB avoided it on the tested virtual machine.
> - The relocated guest rediscovered the USB disk, mounted application views and responded to input. Physical hardware, Secure Boot and a physical USB keyboard remain untested.

![Atlas after returning from the component inspector in the UEFI guest](_assets/genode-020-high20-closed.png)

*The final frame of the UEFI replay. Web and Folio occupy independent GUI views. The monitor sent Escape to close the inspector, and the shell reported application focus again. The screenshot comes from the guest whose only system disk was the emulated USB device.*

This chapter describes the boot experiment from the disk sectors through the first interactive desktop. It also explains how to reproduce the diagnosis from the saved images without booting them. The separate chapter [[ARTICLE - Atlas in Sculpt - Window management with Blink and independent Genode views|Atlas in Sculpt]] covers the HTML window manager and the ownership of the application views.

## 1. State the question in terms of observable events

A desktop disk can satisfy several increasingly demanding tests. A partition reader can identify its filesystems. A firmware implementation can locate an executable and transfer control to it. A loader can read a kernel image and determine that it fits in the available memory map. A running operating system can drive the storage controller and reopen the disk. Finally, applications can start, present their own surfaces and accept input.

Each test has a different observer. A successful filesystem check can run on the development host without executing a single instruction from the guest. A successful firmware boot can occur before the first guest USB driver exists. A correct desktop screenshot can outlive a stopped input handler. We therefore chose a sequence of events for which each observation reduces the number of possible explanations for a failure.

| Question | Positive observation | What remains to test |
|---|---|---|
| Did firmware select the USB device? | OVMF reports a USB device path and starts the boot entry | Did the boot program locate its menu and files? |
| Did GRUB reach the selected entry? | The configured menu title appears on the console | Did the Multiboot program execute and accept the image? |
| Did Bender run? | The loader prints its version or a specific diagnostic | Can it place every required load segment? |
| Did control reach Genode? | `kernel initialized` followed by the Sculpt version | Which physical devices can the guest drive? |
| Can Sculpt find the package disk? | The guest USB host enumerates a device and its partition service finds the expected GPT entry | Can the deployed applications obtain their content? |
| Did the applications run? | Folio reports its first frame and Web reports a 1024 × 932 content frame | Does the system compose the views and route input? |
| Is the desktop interactive? | The inspector opens, changes selection and closes, with the corresponding focus transitions | Physical input devices and other hardware configurations |

### The machine under test

Atlas is a desktop profile for Sculpt, built here for Genode's x86-64 base-hw kernel. The lab normally starts a raw disk with QEMU's default disk attachment for its q35 launch command. The removable-media experiments explicitly add an xHCI USB controller and attach the raw image to a USB mass-storage device. QEMU runs under KVM and supplies an emulated PC. The host still supplies the processor, storage backing, firmware files and observation tools.

The PC profile selects `platform: pc`, `system: pc`, `gpu: intel` and the PC driver package. The guest in this experiment actually reported a boot framebuffer. That distinction matters when choosing a physical machine. The value in a profile describes a configuration choice. It cannot establish that an Intel GPU driver, hardware-accelerated OpenGL or a particular monitor was exercised.

| Parameter | Value used in the removable-media trials |
|---|---|
| Machine and CPU | q35, KVM, host CPU model, two virtual CPUs |
| Guest RAM | 8,192 MiB through a memfd memory backend |
| System storage | One raw image presented through `qemu-xhci` and `usb-storage`, removable flag enabled |
| Firmware | Default PC BIOS for the control, OVMF with a private variable-store copy for UEFI |
| Video | An explicit VGA device requesting 1920 × 1080, with no host GUI window |
| Networking | Emulated e1000, QEMU user-mode networking |
| Input and observation | QEMU monitor, emulated PS/2 events, serial output and framebuffer captures |
| Writes | A temporary disk snapshot for the guest and a fresh OVMF variable store per UEFI run |

This is a test of the image and a specific collection of device models. It exercises far more of the boot path than opening the image in a host filesystem utility. The VM still determines the memory map and the models of the controller and attached devices. The experiment cannot certify a laptop simply because its processor implements the same instruction set.

### The four runs

The two input variables of greatest interest were firmware and physical image placement. A third variable, serial output, affected what we could observe. The table organizes the runs by the question they answer. The BIOS run used the same ordinary image as the initial OVMF attempt.

| Run | Firmware | Bootstrap base | Bender output option | Last decisive observation |
|---|---|---:|---|---|
| `bios20` | SeaBIOS | 2 MiB | `serial` | USB partition found, Folio and Web displayed |
| `usb20` | OVMF | 2 MiB | `serial` | GRUB menu title, then a loader wait on its exit path |
| `efi20` | OVMF | 2 MiB | `serial` plus `serial_fallback` | Explicit reserved-memory overlap, exit status 2 |
| `high20` | OVMF | 10 MiB | `serial` plus `serial_fallback` | Kernel, USB partition, network, both application views and interactive inspector |

The diagnostic image and the relocated image both enable fallback. The diagnostic image was made by modifying the GRUB configuration on a disposable copy. The relocated image came from a new pack with a linker override. These are independent builds. A later comparison checks which executable and document payloads are identical. The runs establish a concrete conflict and a working placement. They do not establish that 10 MiB is the only working value.

## 2. Read the disk as firmware and as an operating system

The file `atlas-usb-uefi.img` is a complete disk image. Its first byte corresponds to the start of the disk. The file contains a partition table, boot files and an ext2 filesystem holding the Genode payload and depot. This distinction matters for inspection. Passing the start of the whole image to a program expecting the start of an ext2 filesystem would put that program at the wrong offset.

A logical block address, or LBA, numbers sectors from zero. On these images a sector contains 512 bytes. The partition table reports the first and last sector **inclusively**. A half-open byte range is more convenient for calculations because the difference between its endpoints is the byte count.

```text
start byte = first LBA × 512
byte count = (last LBA − first LBA + 1) × 512
end byte   = start byte + byte count
```

The two inspector images are each 1,087,373,312 bytes long. The following layout was read from the UEFI candidate with `sgdisk -p`. Reading the two relevant partition entries from the ordinary disk produced the same offsets and lengths.

| GPT entry | Name | First LBA | Last LBA | Byte offset | Extent |
|---:|---|---:|---:|---:|---:|
| 1 | `BIOSBOOT` | 2,048 | 4,095 | 1,048,576 | 1 MiB |
| 2 | `GRUB2` | 4,096 | 20,479 | 2,097,152 | 8 MiB |
| 3 | `GENODE*` | 24,576 | 2,121,727 | 12,582,912 | 1,024 MiB |

The second partition begins 2 MiB into the disk. The original bootstrap was also linked at physical address 2 MiB. These numbers refer to different address spaces. Moving a partition on disk would change where a block reader finds the bytes. It would leave the physical segment addresses inside the ELF unchanged. Conversely, the successful relink changed those physical addresses while the partition starts stayed fixed.

### Firmware locates an EFI application

An EFI System Partition contains executable files in a layout understood by firmware. The [UEFI boot manager specification, section 3.5.1.1](https://uefi.org/specs/UEFI/2.10/03_Boot_Manager.html) defines the default filename convention for removable media when the device path does not supply a filename. For x86-64 the relevant path is `\EFI\BOOT\BOOTX64.EFI`.

The lab's disk builder copies the GRUB EFI programs into that directory on partition 2. Reading the installed FAT filesystem produced the following results. The paths below use the spelling emitted by the extraction utility.

| EFI application | Bytes | First 16 hexadecimal characters of SHA-256 |
|---|---:|---|
| `efi/boot/bootia32.efi` | 589,824 | `a1feb71ab95a0b29` |
| `efi/boot/bootx64.efi` | 880,640 | `679922b409f0fd67` |

Both files were identical across the ordinary and relocated inspector disks. The presence of a 32-bit EFI program records what the disk builder included. The experiment used x86-64 OVMF. It provides no execution evidence for the 32-bit path.

The firmware trace in the successful run included the following entry.

```text
BdsDxe: starting Boot0001 "UEFI QEMU QEMU USB HARDDRIVE 1-0000:00:02.0-1" from PciRoot(0x0)/Pci(0x2,0x0)/USB(0x0,0x0)
```

That path identifies a USB device below a PCI controller. The entry number belongs to this firmware instance. Requiring another machine to print `Boot0001` would make the test depend on the contents of that machine's variable store. The meaningful observations are the selected device, the execution of the expected boot program and the later kernel and storage markers.

### The third partition serves two consumers

The boot files read by GRUB and the packages opened by the running desktop occupy the ext2 content partition. During boot, GRUB reads the menu, Bender and the compressed Genode image. Later, Sculpt discovers the storage device through its own drivers. That discovery supplies the deployed desktop with access to its on-disk depot. The profile's `depot_on_disk: yes` setting makes the second access essential.

```mermaid
flowchart TD
    F["OVMF selects the removable USB device"] --> E["Partition 2: GRUB EFI executable"]
    E --> G["GRUB reads its menu on partition 3"]
    G --> B["Bender and the compressed boot module"]
    B --> P{"Can the ELF load segments be placed?"}
    P -->|"Conflict"| X["Loader diagnostic and exit"]
    P -->|"Accepted"| K["base-hw bootstrap, core and initial components"]
    K --> U["Sculpt USB host and partition service"]
    U --> D["Partition 3: depot on the discovered USB disk"]
    D --> A["Atlas, Web, Folio and Sketch"]
```

Suppose a developer sees the kernel banner and then a component graph with no browser. Firmware has already succeeded at the task of starting a loader. A useful next observation is whether Sculpt reports the expected content partition and can open the packages. Replacing the EFI executable would change an earlier stage for which there is already positive evidence.

## 3. Follow the executable handoff

The disk carries several executables with different calling conventions. The firmware starts an EFI program. GRUB starts a Multiboot2 program. That program receives another file as a module and loads the system image. Identifying the current executable tells us which source tree and diagnostic interface can explain a failure.

The ordinary inspector disk contained the following menu. This is the text read back from the installed filesystem.

```text
insmod font
loadfont /boot/font.pf2
set timeout=0
set gfxpayload=auto
menuentry 'Genode on base-hw' {
 insmod multiboot2
 multiboot2 /boot/bender serial intel_hwp_performance
 module2 /boot/image-hw.elf.gz image-hw.elf
}
```

The command beginning with `multiboot2` selects `/boot/bender`. The command beginning with `module2` makes the Genode image available to that program. The filename on disk ends in `.gz`. The loaded system's memory requirements follow from the decompressed ELF and its program headers. Using the size of the compressed file to predict the physical interval would substantially underestimate the extent.

The [GNU Multiboot2 specification](https://www.gnu.org/software/grub/manual/multiboot2/multiboot.pdf) describes the boot information structures, including module descriptions and physical memory information. The case-specific evidence here comes from the actual GRUB configuration, the diagnostic produced by Bender and the ELF headers read from the installed images.

### Inner core and outer bootstrap

Genode's `tool/run/boot_dir/hw` constructs a system image in two links. It collects the initial modules and combines them with the board-specific core archive. It then combines the result, `core.elf`, with the bootstrap object. The outer executable is named `image-hw.elf`. The procedure below omits syntax checks, optional debug products and packaging.

```text
collect the initial boot modules
link core-hw-pc.a and those modules into core.elf at core_link_address()
strip the core image
link bootstrap-hw-pc.o and core.elf into image-hw.elf at bootstrap_link_address()
strip and compress image-hw.elf
write GRUB's menu and assemble the disk
```

For this 64-bit build, `core_link_address` returns `0xffffffc000000000`. It is the high address printed during the core link. The value implicated in this failure comes from a different procedure, `bootstrap_link_address`. Its default path reads `repos/base-hw/board/pc/image_link_address`, which contains `0x00200000`. We changed only the bootstrap address hook and the loader's serial options in the variant. The high core link address remained unchanged.

This organization explains why a kernel deployment change did not require a browser rebuild. The large browser and shell executables are separate depot payloads. Their hashes can remain stable while the outer boot executable changes. Conversely, a change in an initial component linked into the core can change the extent of the outer executable even if the numerical bootstrap base stays fixed.

### A firmware mode and an image construction mode are different inputs

The run tool supports multiple image-building paths. In the base-hw boot script, the dedicated `image/uefi` branch appends `serial_fallback` to Bender's options. The ordinary `image/disk` path installs the disk bootloader and also produces an EFI System Partition, but the original disk menu only requested `serial` and the HWP setting.

A disk generated through the ordinary path can therefore be selected by UEFI firmware while retaining a different serial configuration from the one used by the dedicated UEFI path. The first failed run demonstrates the practical consequence. It was possible to see firmware and GRUB messages over serial while missing the loader's explanation of its own failure.

## 4. Diagnose the last visible message

A console preserves the last message it received. That message can remain visible while the processor executes another program, waits for a device or runs an error handler whose output goes elsewhere. Before changing the USB configuration, we needed to establish whether execution was still in GRUB.

![Firmware and the GRUB title remain on the failing guest display](_assets/genode-020-efi-progress.png)

*The original OVMF attempt. The visible menu title is correct. The display contains no explanation of the subsequent loader failure. This is the complete guest framebuffer, including the unused black area.*

The QEMU monitor provided three useful observations during the first attempt. First, the VM was running. Second, its virtual stick had already supplied 39,434,240 bytes across 1,229 read operations when sampled. Third, the processor's instruction pointer was `0x001836ef`. We could examine that address in the exact Bender executable shipped with the lab build.

The storage counters do not measure unique disk bytes. Multiple reads can cover the same sectors, firmware can prefetch and callers may read more than the final file length. The observation established substantial disk activity. It did not prove complete or correct ELF delivery. The instruction pointer identified the executable much more precisely.

### Identify the code at the current instruction pointer

The Bender file in the prepared boot tree is a 32-bit x86 ELF executable with symbols. The following commands read that file without changing it. The range around the observed instruction includes the timer loop. The second range includes the call site on the exit path.

```sh
cd ~/code/others/sculpt-lab/source
bender=build/boot/disk/boot/bender
file "$bender"
nm -n "$bender" | grep -E ' (wait|__exit|out_char)$'
objdump -d --start-address=0x1836d4 --stop-address=0x1836fe "$bender"
objdump -d --start-address=0x18372f --stop-address=0x18377f "$bender"
```

At `0x1836ef` the sampled instruction reads input port `0x40` in `wait`. A caller in `__exit` issues a call to `wait` at `0x183759`. The next instruction at `0x18375e` prepares a period character for output. The return address found on the sampled stack was `0x18375e`. The count in the relevant register decreased between samples. Together the caller, return address and changing count support a much more specific diagnosis than a single instruction sample could.

```text
001836d4 <wait>
  1836ed   out    %al,$0x43
  1836ef   in     $0x40,%al      observed instruction
  ...
0018372f <__exit>
  183754   mov    $0x3e8,%eax
  183759   call   1836d4 <wait>
  18375e   mov    $0x2e,%eax     observed return address
  183763   call   1836fe <out_char>
```

The excerpt is abbreviated and annotated. The literal addresses identify this Bender binary. A rebuild can move functions. To repeat the method with a different executable, locate the symbols and check its own call sites. Reusing these addresses without confirming the executable identity would weaken the diagnosis.

The observation also puts a limit on what can be inferred about boot latency. Time spent in a loader's exit countdown is failure handling. Including it in the distribution of healthy kernel startup times would obscure the reason for the delay. No Genode IPC measurement, browser heap setting or desktop repaint optimization could have shortened this path into a successful boot.

### Restore the diagnostic channel while keeping placement unchanged

The first intervention changed the options passed to the loader. The private diagnostic image used the same starting disk as `usb20`. Its GRUB menu added `serial_fallback` to the existing Bender line. The script extracted partition 3 into a regular scratch file, replaced the menu through `debugfs`, compared the new file with the intended contents and ran a read-only filesystem check. It then wrote that partition into a disposable image copy.

The distinction between this change and a relink is essential. The diagnostic step did not need to modify the bootstrap, move the content partition or replace the EFI program. At the original placement, the next run printed the following lines.

```text
Bender Version 0.9-beta7-51-g77a6918-dirty
Patching BDA with I/O port 0x3f8.
Bender: Hello World.
hwp config: eeo=na irq=na hwp=na epp=na epb=na
Reserved memory 800000+8000 type=4 overlaps with phdr 444000+5e4d000

Exit with status 2.
Rebooting...
```

The full output reported a serial port at `0x3f8` in the BIOS Data Area, abbreviated BDA. The decisive line identified two ranges and classified the first as reserved. The program then reported an exit, consistent with the earlier state observed in the monitor. Enabling the diagnostic had made an existing failure legible. We still had to explain the two ranges and remove the overlap.

### What does type 4 establish?

The number belongs to the loader's report of the boot-time memory map. Several stages in this chain use numbered memory types. Interpreting the number as an arbitrary UEFI descriptor value without checking the interface would be a mistake. Under the [Multiboot2 memory-map convention](https://www.gnu.org/software/grub/manual/multiboot2/multiboot.pdf#page=18), type 4 describes reserved memory that must survive hibernation.

The placement calculation needs only two facts that the installed loader supplies directly. The interval starts at physical address `0x800000`, and Bender treats its `0x8000` bytes as unavailable. The log does not identify the specific firmware allocation responsible for the reservation. We did not capture a complete firmware allocation history. We can demonstrate the intersection without assigning ownership of those pages to any particular firmware subsystem.

## 5. Calculate the conflict from the ELF program headers

An ELF file describes both bytes stored on disk and a program image in memory. A loader reads the program header table to find the segments that must be placed. A segment is a range with a location, an extent and access attributes. It can occupy more bytes in memory than it consumes in the file.

The [ELF generic ABI, chapter 7](https://gabi.xinuos.com/elf/07-pheader.html) defines the program-header fields. In this boot case the loadable segments have explicit physical addresses. The ordinary and relocated ELF listings show equal virtual and physical values for each outer segment. The calculation below uses the physical column explicitly.

| Field | Meaning in this calculation |
|---|---|
| `p_type` | Select `PT_LOAD` records, printed as `LOAD` by `readelf` |
| `p_offset` | Where the segment's file-backed bytes begin inside the decompressed ELF |
| `p_vaddr` | The virtual address specified by the program header |
| `p_paddr` | The physical starting address relevant to placement of this boot image |
| `p_filesz` | Number of bytes supplied from the file for that segment |
| `p_memsz` | Physical extent the loader must accommodate |
| `p_flags` | Access flags, including read, write and execute |
| `p_align` | Alignment information for this segment |

### Read a real row

The original disk contains three loadable segments. The following rows are from `readelf -lW` after extracting and decompressing `/boot/image-hw.elf.gz`. The values appear in hexadecimal.

```text
Type  Offset    VirtAddr  PhysAddr  FileSiz    MemSiz     Flags  Align
LOAD  0x001000  0x200000  0x200000  0x02a134   0x02a134   R E    0x1000
LOAD  0x02c000  0x22b000  0x22b000  0x010d24   0x219000   RW     0x1000
LOAD  0x03d000  0x444000  0x444000  0x5e4d000  0x5e4d000  R      0x1000
```

The read-write segment illustrates the difference between file size and memory size particularly well. It has 68,900 file-backed bytes and occupies 2,199,552 bytes in memory. The excess is 2,130,652 bytes. An overlap test based only on `p_filesz` would fail to account for that excess. The segment involved in the actual failure is the third row. Its two extent fields happen to be equal.

The program header's alignment is `0x1000`, or 4 KiB. The project chose a 2 MiB boundary when moving the bootstrap, following the granularity of the original board placement and its early large-page layout. The ELF table alone does not impose a 2 MiB minimum. The decision to preserve that alignment is a project choice for this experiment.

### Use half-open intervals

For a physical range with starting address *a* and length *n*, write the occupied addresses as [*a*, *a* + *n*). The first address is included. The address at the upper limit belongs to the next range. If two ranges merely meet at a boundary, their overlap is zero.

Bender prints hexadecimal values without the `0x` prefix in the diagnostic line. Substituting the reported start and length gives the following two intervals.

```text
Reserved region
    start  = 0x00800000
    length = 0x00008000
    end    = 0x00808000

Third loadable segment
    start  = 0x00444000
    length = 0x05e4d000
    end    = 0x06291000
```

For any two intervals, take the larger lower bound and the smaller upper bound. The positive difference between these values is the number of shared bytes. If the difference is negative, the intervals are disjoint. This formulation also handles the special case in which one interval contains the other.

```python
def shared_bytes(a, a_size, b, b_size):
    first = max(a, b)
    limit = min(a + a_size, b + b_size)
    return max(0, limit - first)

assert shared_bytes(0x444000, 0x5e4d000, 0x800000, 0x8000) == 32768
assert shared_bytes(0xc44000, 0x5e4d000, 0x800000, 0x8000) == 0
```

In the first case the larger starting address is `0x800000`. The smaller end is `0x808000`. Their difference is `0x8000`, or 32,768 bytes. Every byte of the reported reservation lies inside the original third segment. The problem is independent of how many gigabytes are available elsewhere. A loader honoring these fixed addresses requires the specified interval to be usable.

### Check the whole image

Testing the single row named by an error message is useful during diagnosis. A proposed correction needs a test of all the rows, because moving the image also moves the executable and writable segments. The following table gives the intervals computed from both installed files. Each pair uses the same memory size.

| Segment | Original physical interval | Relocated physical interval | Original overlap | Relocated overlap |
|---|---|---|---:|---:|
| Executable | [`0x200000`, `0x22a134`) | [`0xa00000`, `0xa2a134`) | 0 B | 0 B |
| Writable | [`0x22b000`, `0x444000`) | [`0xa2b000`, `0xc44000`) | 0 B | 0 B |
| Read-only | [`0x444000`, `0x6291000`) | [`0xc44000`, `0x6a91000`) | 32,768 B | 0 B |

The new image starts above the reported reservation. Its highest segment now extends 8 MiB farther into physical memory. The calculation establishes that the measured conflict disappeared. A complete static placement check would require the rest of the machine's memory map as well. The successful boot supplies additional evidence for this particular machine.

### Why 10 MiB was chosen

The original placement was `0x200000`. We wanted a replacement that preserved the original 2 MiB boundary convention and placed even the lowest segment above `0x808000`. Rounding that exclusive endpoint up to the next multiple of `0x200000` gives `0xa00000`.

```python
alignment = 2 * 1024 * 1024
reserved_end = 0x800000 + 0x8000
new_base = ((reserved_end + alignment - 1) // alignment) * alignment
assert new_base == 0xa00000
assert new_base - 0x200000 == 8 * 1024 * 1024
```

The reservation starts exactly on the 8 MiB boundary. Rounding its **start** would therefore choose an address inside the reserved region. Rounding its **end** produces the intended result. This is a useful check whenever a short reservation begins on an otherwise attractive alignment boundary.

Adding more guest RAM would leave the requested addresses unchanged. Reducing the browser package would remove bytes from the on-disk depot, while the conflict concerns a segment of the bootstrap executable. A change to that executable's physical placement directly addresses the failed predicate Bender reported.

## 6. Apply the change at the build boundary

The build already exposes separate procedures for determining the bootstrap address and constructing loader options. A small run-tool include can specialize those procedures for one experimental image. This keeps the default board file intact and leaves a second disk available for comparison.

The ordinary build sources Genode's base-hw boot script before the profile-specific execution include. The test verified Tcl procedure replacement and checked that order in the build log. The experiment adds these definitions in `05-ovmf.inc`.

```tcl
proc bootstrap_link_address { } { return 0x00a00000 }
proc boot_output { } { return "serial serial_fallback" }
```

The first procedure controls the outer link. The second preserves the diagnostic option that revealed the problem. The existing HWP option is still added by the run tool. Reading the final GRUB menu back from the ordinary and relocated images gives the following difference.

```diff
- multiboot2 /boot/bender serial intel_hwp_performance
+ multiboot2 /boot/bender serial serial_fallback intel_hwp_performance
  module2 /boot/image-hw.elf.gz image-hw.elf
```

A reviewer looking only at this diff would see the logging change and miss the placement change. The new base is encoded in the linked ELF program headers. The most reliable review checks both the configuration file and the extracted executable.

### Keep the control image available

The GENODE-019 packaging script accepts an optional include. Without an argument it uses `/dev/shm/desk19/pack`. With the UEFI include it uses `/dev/shm/desk19/variant`. The two output paths allow both images to coexist. During the pack, the helper also applies the lab's existing temporary depot quota adjustment to the shared Sculpt manager source and reverses it on exit. Separate output directories do not make two simultaneous packs safe in that source tree. Run one pack at a time.

The profile uses a 576 MiB depot ROM reservation for the combined desktop. The quota makes the staged package set available to the running system. The Bender conflict occurred before that service started. Raising the quota again would have addressed an unrelated resource boundary.

The image builder packages the selected system, names the content partition and invokes the project's image check. We then copied the successful variant to a distinct filename and compared the copy against the generated image digest. The regular desktop shortcut continues to select the ordinary disk.

### Compare artifacts before attributing the result

The two raw disks have different SHA-256 values. A whole-file digest identifies a particular artifact, including its filesystem metadata. It cannot tell us which application changed or whether both disks use the same bootloader. To investigate that question, the report's inspection script reads each relevant file independently from the installed disk.

| File or object | Ordinary disk, bytes | Relocated disk, bytes | Same SHA-256? |
|---|---:|---:|---|
| x86-64 EFI program | 880,640 | 880,640 | Yes |
| Bender | 29,012 | 29,012 | Yes |
| GRUB menu | 221 | 237 | No |
| Compressed boot image | 38,015,383 | 38,015,524 | No |
| Decompressed boot ELF | 99,132,352 | 99,132,352 | No |
| Atlas native host | 135,288,688 | 135,288,688 | Yes |
| Native window manager | 372,056 | 372,056 | Yes |
| Web browser | 203,114,448 | 203,114,448 | Yes |
| Folio host | 126,566,736 | 126,566,736 | Yes |
| Sketch | 97,320 | 97,320 | Yes |
| Desktop HTML, CSS and bundled JavaScript | 274,056 | 274,056 | Yes |

The decompressed executables have equal file sizes, and all three loadable segments retain their original extents. Their addresses differ by exactly `0x800000`. Compressing the two byte streams produced files differing in length by 141 bytes. That difference contains no useful estimate of how far the image moved.

The matching application hashes establish that reaching Web and Folio on the UEFI run did not require substituting smaller clients or a different desktop document. They say nothing about the identity of every file in the filesystem. The native desktop still depends on the project's previously assembled engine and package set. The inspection does not constitute a clean-source rebuild or an assertion of bit-for-bit reproducibility.

## 7. Read a successful boot beyond the kernel banner

The relocated run supplies a sequence of independent observations. Bender initialized the serial port and reported two processor IDs. Genode printed its kernel initialization marker and the Sculpt version. The boot framebuffer component established a display. The USB host discovered the disk, followed by the partition service. Only after those events do the application messages establish that the intended desktop appeared.

The following selected lines preserve their order in `high20`. The full evidence files include the additional scene transitions and network report.

```text
kernel initialized
Genode sculpt-26.10-2-gc0cc72e
[init -> runtime -> boot_fb] using boot framebuffer: 1920x1080x32 @ 0x80000000 type=1 pitch=7680 -> 1920x1080
[init -> runtime -> usb_host] usb 2-1: new SuperSpeed USB device number 2 using xhci_hcd
[init -> runtime -> usb-2-2.part] GPT Partition 3: LBA 24576 (2097152 blocks) type: '0fc63daf-8483-4772-8e79-3d69d8477de4' name: 'GENODE*'
[init -> runtime -> panel] blink first frame panel
[init -> runtime -> shell] DESK mounted folio id=2
[init -> runtime -> shell] DESK mounted web id=3
[init -> runtime -> browser] web_browser content frame 1024x932 generation=1
```

The boot banner contains a version string for the packaged system. The source revision implementing the inspector is identified separately by Git, and the boot artifact is identified by its SHA-256. Keeping these identifiers separate avoids assigning every package in a composed image to the commit printed in a single banner.

### Cross-check the partition from inside the guest

The partition report identifies the third entry by its starting LBA, block count and name. Multiplying 2,097,152 blocks by 512 bytes gives 1,073,741,824 bytes. Multiplying the first LBA by the same sector size gives 12,582,912 bytes. These match the host's parsed GPT entry. The guest therefore observed the expected disk geometry after taking over the controller.

The device label `usb-2-2.part` describes this particular enumeration. The same stick attached to another port or controller could acquire a different label. A useful validation records the actual path while comparing the stable geometry, expected name and the application results. On a machine with several disks, matching the name alone would be insufficient to identify a device.

The network component also reported an interface address of `10.0.2.15/24` with gateway `10.0.2.2` and DNS server `10.0.2.3`. These values are observations from QEMU user networking. The browser screenshot shows the local start page. An assigned address and a rendered local page do not establish completion of an external HTTPS transaction during this trial.

### Compare the two successful firmware runs

A display can have the same pixel dimensions under different physical mappings. The BIOS and OVMF traces make this distinction directly visible.

| Measurement | BIOS control | Relocated OVMF run |
|---|---:|---:|
| RAM assigned to `init`, as printed | 8,086 MiB | 8,080 MiB |
| Capabilities assigned to `init` | 64,536 | 64,536 |
| RAM allowed for the runtime after its warning | 8,443,449,280 bytes | 8,437,432,256 bytes |
| Framebuffer base | `0xfd000000` | `0x80000000` |
| Framebuffer format | 1920 × 1080 × 32 | 1920 × 1080 × 32 |
| Pitch, bytes per row | 7,680 | 7,680 |

The pitch is the byte distance between the starts of consecutive scanlines. At four bytes per pixel, 1,920 pixels require 7,680 bytes. The reported pitch therefore leaves no per-row padding in these runs. The visible image occupies 8,294,400 bytes at either base. A component that assumed the BIOS framebuffer address would target the wrong range under OVMF despite receiving the same requested resolution.

The printed RAM values differ by 6 MiB at the displayed precision. That difference cannot be explained solely by the 32 KiB interval in the failed boot. The two successful runs differ in firmware and bootstrap placement, and these logs do not account for each allocation before `init`. They also report the same capability budget. Neither figure is a browser heap measurement.

Both successful runs include a warning that the configured runtime RAM exceeds the available amount. The runtime proceeds with a reduced allocation. Both also contain `prepare` shell diagnostics about an unknown file descriptor passed to `fcntl`. Those messages deserve their own investigation. They occur after kernel initialization in runs that subsequently render Web. They cannot explain why the original OVMF run exited before entering the kernel. The comparison illustrates why a diagnostic should be associated with a component and an execution stage before it is treated as the cause of a failure.

![The unmodified inspector profile started through legacy BIOS with an emulated USB disk](_assets/genode-020-bios20-desktop.png)

*The control run confirms that the guest USB path and package layout can support this desktop at the original bootstrap address under a different firmware. It does not test the failed UEFI placement.*

### Use an interaction as the final check

The test sent F12 to leave Sculpt's management screen. It then moved the emulated pointer to the Components control, clicked the Web client, entered the text `atlas`, selected the matching row and dismissed the view with Escape. This uses the desktop's event path. The workload does not inject a prepared graph into the guest document.

![The live graph in the relocated OVMF guest with the window manager selected](_assets/genode-020-high20-wm.png)

*The inspector reported 44 components in this capture. The native window manager sits between its configured providers and four clients. The controller and storage arrangement differs from the regular disk launch, whose captured inspector listed 42 components. A count alone cannot identify exactly which nodes changed.*

The shell reads the runtime graph through a ROM session and uses Blink to render the panel. Its opening gives us a useful second marker after the first desktop frame. In the UEFI trace, shell frame 4 carried registry serial 4, focus 3 and seven declared layers. Frame 5 carried the same serial, focus zero and eight layers. Frame 16 returned to focus 3 and seven layers. The additional layer belongs to the inspector. The unchanged registry serial is consistent with reusing the existing application windows.

This replay tests monitor-driven keyboard and pointer events. The USB device being exercised as physical storage is emulated independently of that input path. The run does not establish that a USB keyboard, a touchpad or an external mouse will work with the controller on a physical PC.

## 8. Reproduce the inspection without booting a guest

The most useful starting point for a reviewer is the pair of installed images. The inspection can be repeated on a host with no KVM device. The script expects the two trusted raw lab disk files, 512-byte logical sectors, the recorded GPT partition numbering and the installed Atlas depot layout. It copies individual partitions into a private temporary directory and reads their contents without mounting them. It does not write to the original disks.

The retained files are local build products. The repository contains the build scripts, logs, captures and the inspection program. The checksums below identify the artifacts used in the article.

| Role | Path relative to `~/code/others/sculpt-lab` | SHA-256 |
|---|---|---|
| Ordinary inspector disk | `atlas-hw.img` | `458a158cca7c165ae570ef31ee9a54cbdbb1e3e2eae528e0466edc96fd1a84ba` |
| Relocated UEFI candidate | `atlas-usb-uefi.img` | `5853315214582997ca356bac7aa6b63486a4b16e9880f95f7db0e59af9845de9` |

The archive `atlas-hw-019.img` predates the Components feature. It belongs to the first window-manager experiment. Selecting that image as the control for the UEFI comparison would introduce changes to the application host and the desktop document.

### Inspect the disk files

Use the following definitions in the prepared lab. The command requires Python 3, `sha256sum`, `sgdisk`, GNU `dd`, `7z`, `debugfs`, `readelf` and sufficient temporary space for an extracted 1 GiB partition, the EFI partition and the uncompressed boot executable. The code uses the diagnostic recorded in the ticket to obtain the reserved interval. It does not infer a physical machine's map from its disk.

```sh
cd ~/code/others/sculpt-lab/source
project=~/code/wesen/2026-12-15--genode-falkon-sel4
tickets="$project/ttmp/2026/12/18"
here="$tickets/GENODE-020--live-sculpt-components-in-atlas/scripts"
prior="$tickets/GENODE-019--html-window-manager-for-independent-genode-applications/scripts"

sgdisk -p ../atlas-usb-uefi.img
python3 -B "$here/06-inspect-images.py" ../atlas-hw.img ../atlas-usb-uefi.img
```

The [saved inspection transcript](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/installed-images.txt) includes the complete hashes and both GRUB configurations. A reviewer can compare the two reports in four steps.

1. Identify the intended disk files by their whole-file hashes. If a local image has been repacked, record that fact before comparing individual payloads.
2. Compare the EFI and Bender digests. These checks establish whether the executables that run before the system image are the same.
3. Inspect every `LOAD` range and the computed overlap. The published control totals 32,768 overlapping bytes. The published variant totals zero against this recorded reservation.
4. Compare the application hashes. This tests the claim that the same desktop components run after the lower-level change.

The program checks the overlap totals for the two supplied images. It prints the hashes for review. It does not enforce equality against every historical digest. This division lets a later build reveal changed payloads even if its segment placement remains suitable.

### Reproduce a single interval independently

A short check is possible using just the two committed `readelf` excerpts. Their rows are saved in wide format, so each load record occupies one line. Fields 4 and 6 in the human-readable table give the physical address and memory size. The corresponding Python indexes are 3 and 5.

```python
from pathlib import Path

def measured_overlap(listing: Path):
    reserved = (0x800000, 0x808000)
    for line in listing.read_text().splitlines():
        columns = line.split()
        if not columns or columns[0] != "LOAD":
            continue
        start = int(columns[3], 16)
        end = start + int(columns[5], 16)
        left = max(start, reserved[0])
        right = min(end, reserved[1])
        yield start, end, max(0, right - left)

# Run from the GENODE-020 ticket directory.
for name in ("default-segments.txt", "relocated-segments.txt"):
    for lo, hi, count in measured_overlap(Path("sources") / name):
        print(name, hex(lo), hex(hi), count)
```

This check uses a fixed reserved interval because its subject is a particular recorded failure. To investigate another machine, substitute the ranges reported for that boot. Changing only the input ELF and retaining the original map answers a narrower question about the original virtual machine.

## 9. Repeat the boot sequence in the prepared lab

A boot reproduction needs an independent serial record per run, a way to observe the framebuffer and a way to stop a guest that never reaches the desktop. The provided scripts give each VM a named monitor socket. They take a lock to serialize the experiments. Run them from the Genode source checkout in tmux. Use a second pane in the same checkout for the monitor, and initialize the path variables from the preceding section in each pane.

The scripts take fresh run names. The examples below use names different from the recorded trials to preserve the existing serial logs. The ordinary launch script supplies the disk as a private snapshot. For UEFI the code image is read-only and the variable store is copied for the individual guest. QEMU documents the temporary-write behavior in its [system invocation reference](https://www.qemu.org/docs/master/system/invocation.html). No physical USB device is attached by this script.

### First check the successful image

Start with the relocated candidate. This test exercises the entire expected path and establishes that the host has the required QEMU, KVM and OVMF setup before attempting to reproduce an expected failure.

```sh
bash "$here/03-usb-preflight.sh" reviewHigh uefi ../atlas-usb-uefi.img
```

In the monitor pane, inspect the serial record. Wait for both mounts, the Folio first frame and the Web content frame before driving the pointer. The guest starts on the management screen. The replay sends F12 itself. Running it a second time from a different screen state would change the meaning of the first key.

```sh
monitor="$project/ttmp/2026/12/17/GENODE-006--blink-in-a-native-genode-window/scripts/04-monitor.py"
log="$here/../sources/local/reviewHigh.serial"
grep -E 'kernel initialized|GPT Partition 3|DESK mounted|first frame panel|web_browser content frame' "$log"
bash "$here/02-replay.sh" reviewHigh
python3 -B "$monitor" reviewHigh quit
```

Inspect the captures under `sources/local` along with the frame log. The replay uses positions calibrated for the fixed 1920 × 1080 screen and Sculpt's pointer acceleration. A visible desktop at another resolution may place the taskbar controls elsewhere. Such a mismatch is an input-replay problem until there is evidence for a failure of rendering itself.

### Repeat the control and diagnostic trials

After the previous guest exits, the following invocations reproduce the control and the original UEFI configuration. Each invocation occupies its pane until the named guest stops. End one guest with the monitor command in the other pane before starting the next. The failed UEFI trial can remain in an exit countdown, so waiting for the Web marker in that trial would never be an appropriate completion test.

```sh
bash "$here/03-usb-preflight.sh" reviewBios bios ../atlas-hw.img
# In the monitor pane after inspection
python3 -B "$monitor" reviewBios quit

bash "$here/03-usb-preflight.sh" reviewOriginal uefi ../atlas-hw.img
# In the monitor pane after collecting the last message
python3 -B "$monitor" reviewOriginal quit
```

To expose the loader diagnostic, create the private GRUB variant. This helper assumes the original menu line and a prepared scratch directory. It recreates named files under `/dev/shm/desk19`. Keep any existing diagnostic outputs from that directory separately if they are needed for comparison.

```sh
mkdir -p /dev/shm/desk19
bash "$here/04-efi-serial.sh"
bash "$here/03-usb-preflight.sh" reviewSerial uefi /dev/shm/desk19/atlas-efi.img
# In the monitor pane
grep -E 'Bender|Reserved memory|Exit with status' "$here/../sources/local/reviewSerial.serial"
python3 -B "$monitor" reviewSerial quit
```

### Rebuild the relocated variant

This final step assumes the prepared desktop packages, the Genode build tools, the PC boot template, the native host and the current UI output. The companion desktop chapter describes those inputs. The lab script creates a separate variant directory, reuses the system's build machinery and checks packaged content after assembly. It is an incremental project build.

```sh
bash "$prior/05-pack.sh" "$here/05-ovmf.inc"
candidate=/dev/shm/desk19/variant/atlas.img
python3 -B "$here/06-inspect-images.py" ../atlas-hw.img "$candidate"
bash "$here/03-usb-preflight.sh" reviewRepack uefi "$candidate"
# In the monitor pane after inspection
python3 -B "$monitor" reviewRepack quit
```

The output directory is volatile. The installed `atlas-usb-uefi.img` is a separately retained copy of the article's verified variant. A subsequent pack in the scratch directory does not update that retained file or the regular `try-atlas` launcher.

## 10. Transfer the experiment to a physical PC

The next defensible test is a removable-media boot on a spare machine whose devices can be identified. A useful first target is an x86-64 PC with a 1080p display and wired Ethernet, preferably with a known working stock Sculpt configuration. The Atlas layout currently assumes a single 1920 × 1080 display. Intel integrated graphics is a reasonable candidate given the selected profile. The virtual VGA result supplies no compatibility verdict for a particular graphics adapter.

Run the stock Sculpt image first and record the machine model, firmware version, boot policy, selected display mode, storage controller, input devices and network adapter. The most informative control uses the same machine, port, display and peripherals for both boots. Then test the candidate using dedicated removable media. Internal disks are outside the scope of this experiment. The lab has not written a physical stick or changed firmware settings.

A physical machine may accept a different set of EFI executables and reserve different memory regions. The tests used the regular OVMF code image and an isolated variable store. They do not qualify the image for Secure Boot. Record any firmware refusal as a separate observation from a loader placement failure. They occur at different stages and provide different evidence.

| Last observation on the physical PC | First follow-up measurement |
|---|---|
| No candidate appears in the boot selector | Check the selected physical media, partition table, firmware boot policy and EFI file layout |
| A firmware entry starts, but no menu is visible | Establish whether GRUB executes and which output device is active |
| The GRUB title appears and output stops | Obtain loader output or a serial trace and identify the last executing program |
| A reserved-memory conflict is printed | Compare the actual reported interval with every loadable segment of the exact image |
| The kernel starts but no desktop package appears | Check USB controller discovery, partition geometry and depot access |
| Applications report frames but the monitor is blank | Compare the selected framebuffer mode, pitch and output path with the connected display |
| The desktop appears but interaction fails | Test physical input enumeration and routing before using a coordinate-based replay |
| The browser displays a start page but no network page loads | Check link, address assignment, DNS and a controlled request as separate stages |

For startup timing, choose two explicit endpoints. A useful firmware-inclusive measurement starts at the recorded boot selection and ends at the first verified input response. A separate operating-system measurement starts at the kernel marker and ends at that same response. When serial output and display observations use different clocks, capture both on one external timebase or establish their offset. The existing UEFI evidence establishes the event order. It does not contain a calibrated latency comparison with physical hardware.

The physical test should preserve the actual memory map if the platform can report it. One general solution for varying machines would be a supported relocatable bootstrap with loader-selected placement. That requires confirming which addresses are resolved at link time and which can be relocated during startup. A fixed address is sufficient for this measured experiment. It should remain a variant until tested on the intended machines.

## 11. Source and experimental record

The following material supports reconstruction of the experiment. The Genode source links identify revision `0ebdac6`. The research links pin the scripts and evidence used for the disk comparison. The two disk images themselves remain in the prepared lab.

| Source | What to examine |
|---|---|
| [Atlas PC profile](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/sculpt/atlas-pc.sculpt), [deployment](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/sculpt/deploy/atlas) and [PC device options](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/gems/sculpt/option/board-pc) | Which parts of the system depend on hardware discovery and on the depot |
| [Base-hw boot construction](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/tool/run/boot_dir/hw), [PC image address](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/base-hw/board/pc/image_link_address) and [early page tables](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/repos/base-hw/src/bootstrap/spec/x86_64/crt0_translation_table.s) | The two links, the original placement and the early mapping granularity |
| [Disk builder](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/tool/run/image/disk), [pack helper](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/tool/pack-sculpt-image) and [readback checks](https://github.com/wesen/genode-sculpt/blob/0ebdac6737c7c04183923e2a33d3f41ba1bb43cc/tool/check-sculpt-image) | How the EFI programs, boot content and deployment are assembled and verified |
| [Atlas pack script](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-019--html-window-manager-for-independent-genode-applications/scripts/05-pack.sh) and [OVMF include](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/scripts/05-ovmf.inc) | How to apply the variant while retaining the ordinary pack |
| [USB launcher](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/scripts/03-usb-preflight.sh), [diagnostic image helper](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/scripts/04-efi-serial.sh) and [interaction replay](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/scripts/02-replay.sh) | Actual machine parameters, temporary changes and monitor inputs |
| [Firmware comparison](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/firmware-comparison.txt), [BIOS trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/bios20.serial), [diagnostic trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/efi20.serial) and [relocated trace](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/high20.serial) | Observations from each boot, including warnings common to successful trials |
| [Original program headers](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/default-segments.txt) and [relocated program headers](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/relocated-segments.txt) | Independent inputs for the interval arithmetic |
| [Disk inspection program](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/scripts/06-inspect-images.py) and [saved output](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/sources/installed-images.txt) | Payload sizes, full hashes, actual GRUB menus and computed intersections |
| [Investigation diary](https://github.com/wesen/2026-12-15--genode-falkon-sel4/blob/f11b21c41c7b9dc6fd8bb335ee565bd2f26afa22/ttmp/2026/12/18/GENODE-020--live-sculpt-components-in-atlas/reference/01-implementation-diary.md) | The order in which the symptoms were investigated, including the failed first UEFI attempt |

The relevant external definitions are the [UEFI removable-media boot convention](https://uefi.org/specs/UEFI/2.10/03_Boot_Manager.html), the [GNU Multiboot2 boot information format](https://www.gnu.org/software/grub/manual/multiboot2/multiboot.pdf), the [ELF program-header specification](https://gabi.xinuos.com/elf/07-pheader.html) and [QEMU's system invocation reference](https://www.qemu.org/docs/master/system/invocation.html). These documents define the interfaces. The traces and artifact inspection establish what this build did.

The critical result can be checked in three independent ways. Bender reported a specific interval that it could not use. The original ELF occupies every byte of that interval, and the relocated ELF occupies none of it. The relocated guest then entered Genode, rediscovered the disk and accepted desktop input. Those observations explain the original failure and establish the scope of the successful correction.
