---
title: Separating graphics contracts from kernel services in Glimmung
tags: [project, f12-os, compositor, kernel, qemu]
status: active
type: project
created: 2027-01-01
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: cd945453344b1a2aa82cb25a42dba72839585b27
ticket: F12-KERNEL-GRAPHICS
---

# Separating graphics contracts from kernel services in Glimmung

Glimmung uses a small native user program called Presenter to compose a desktop frame into an output buffer. The program needs the position of each image, the address where it may read its pixels, and the parts of the output that require work. It can perform that calculation without knowing how the kernel represents a process, maps pages or talks to the display controller.

In the previous build, the C compiler received declarations for all of those operations when it compiled the painting function. The program even provided its own implementation of a function from the text console. This article follows the changes that separated the data shared between programs from the code that grants access to it. It covers milestones K1 and K2 of [F12-KERNEL-GRAPHICS](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/design-doc/01-graphics-kernel-boundaries-module-apis-and-service-extraction.md).

The distinction matters when measuring progress toward a microkernel. Moving a function from one kernel file into another changes the organization of privileged code. Moving its execution to a process changes the protection boundary. This work establishes the former and makes the existing user program independent of private kernel declarations. The kernel continues to authorize images, choose mappings, enforce ticket lifetimes and program the display.

## A frame as seen by three participants

The desktop is made of images. A producer can publish a new picture without repainting every other application. Each surface has storage for one or more pictures. A slot identifies a particular region of that storage. Successive pictures may reuse a slot, so an integer slot index alone cannot uniquely identify an image.

The [image key](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/shared/graphics/image.h) contains four unsigned 32-bit values. The surface is the public handle. The allocation distinguishes backing storage when handles exchange their contents. The revision distinguishes successive publications, and the slot locates the bytes. The key names an image. The caller still needs permission to use it.

A panel job describes a different object. It identifies the memory already made available to the current Presenter for a single composition. In particular, a source address in the job makes sense in the receiving process. It does not authorize a client to request an arbitrary physical page.

```text
Surface producer            Kernel                         Presenter
publish slot          ->    record a waiting turn
                            report eligible pictures   ->  select one
                            check offer and selection  <-  send selection
                            pin sources and map output
                            issue job and ticket       ->  paint spans
                            check current ticket       <-  submit
                            revoke loans and submit to display
```

The [Screen request handlers](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/screen/rpc.c) implement the exchanges at the right. The [loan implementation](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/screen/scanout.c) owns their lifetime. The earlier article [[PROJECT REPORT - F12-OS - Recovering an interrupted desktop frame in Glimmung]] follows an interrupted submission, including the difference between cancelling a ticket and cancelling the caller's pending request.

## Reading the panel descriptor

The [panel header](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/shared/graphics/panel.h) contains the layout used on both sides of the process boundary. Clang's x86-64 record layout gives the following offsets in bytes.

| Field | Offset | Meaning |
|---|---:|---|
| `cover` | 0 | Layer bounds and visible spans |
| `debt` | 5,392 | Regions that this output lacks |
| `base` | 38,160 | Readable desktop background |
| `output` | 38,168 | Destination for this ticket |
| `stride` | 38,176 | Distance between destination rows, in pixels |
| `source` | 38,184 | Sixteen source descriptions |
| `cursor` | 38,456 | Premultiplied pointer pixels |

The descriptor occupies 59,192 bytes. Most of that space is bounded data. The damage bits occupy 4,096 words of eight bytes each, or 32,768 bytes. The largest pointer contains 72 × 72 four-byte pixels, or 20,736 bytes. The descriptor contains no full-resolution desktop image. It is mapped into the service. Treating its size as the volume of an RPC payload would give a misleading bandwidth estimate.

Consider a source at local coordinates (17, 3) with a linear pitch of 512 bytes. Its byte offset is `3 × 512 + 17 × 4 = 1,604`. For an output with a stride of 1,280 pixels, that same point relative to the destination origin lies at pixel index `3 × 1,280 + 17 = 3,857`, or byte offset 15,428. Using the destination stride as a byte count would select the wrong row. Tiled surfaces require a different address calculation. The shared `panel_offset` function keeps that calculation beside the source layout. The driver still decides which layout to expose.

The assertions in the header check the complete size and three offsets. A deliberate layout revision now requires editing the assertions alongside the declarations. They catch accidental changes in padding and field order at compile time. They do not validate the contents of a descriptor or authenticate a caller.

## Damage and pixel format

For each output, [marks.c](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/shared/graphics/marks.c) maintains a set of regions missing from that image. One damage bit describes a run of sixteen adjacent pixels on a single row. At four bytes per pixel, that region contains 64 bytes of pixel data. A 1,280-pixel row requires 80 bits, stored in two 64-bit words. An 800-row output needs 1,600 words. The bounded table can represent it. The test suite also exercises a size too large for this representation, where the implementation copies the complete picture.

The [cover calculation](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/shared/graphics/cover.c) determines which producer supplies the next visible span. The [painting function](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/user/graphics/panel.c) combines those two operations. A region may require repair even if the uppermost application has produced nothing new since the previous refresh. The chosen output may be older than that refresh.

The former copy routine queried the console by encoding a pure red pixel and inspecting where the red byte landed. That required every executable using the routine to provide `cell_rgb`. Presenter supplied a fixed implementation. The copy routine now takes the channel-order choice explicitly. The console determines its setting from the display format. Presenter uses the established desktop order.

In the [one-pixel test](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/host/markstest.c), the input word `0xff123456` has red 0x12, green 0x34 and blue 0x56. Reversing the bytes gives `0x563412ff`. Shifting right eight bits gives `0x00563412`, which is exactly the alternate output representation. The extra byte is discarded on this conversion, matching the former three-component color function. Ordinary same-order spans keep their original bulk copy. The randomized repair comparisons and the alternate-order pixel test passed. The run did not compare every rendered guest frame byte for byte.

## Kernel service dispatch

A request enters a named service with an operation, a caller identity, arguments and potentially a byte payload. The dispatcher looks up an operation table. It allocates space for the reply and invokes the handler. An operation that depends on a future event can leave its request outstanding. This behavior is particularly important for graphics because submission and device completion occur at different times.

The four new compilation units register their own tables.

| Module | Examples of decisions local to the handler |
|---|---|
| [Surface](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/surface/rpc.c) | Validate an allocation, distinguish Draw from other callers, check a write job |
| [Screen](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/screen/rpc.c) | Verify the current Presenter, parse an offer, handle a monitor or capture request |
| [GPU](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/gpu/rpc.c) | Interpret engine requests, determine whether a completion is still pending |
| [Display](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/display/rpc.c) | Process scanout, mode and panel controls |

The [dispatcher](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/names.c) retains service names, request scheduling, cleanup and unrelated services. Its source shrank from 3,499 to 1,904 lines. Counting the extracted files shows why this is an organization result. All four handlers still run with kernel privilege.

One detail prevents an apparently harmless refactoring. An operation with no answer yet returns `WAIT`. The dispatcher recognizes it by pointer equality. Defining an identical character array in each translation unit could turn a pending operation into an immediate error. The [private request implementation](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/ipc/request.c) therefore owns the single definition. It also owns argument parsing and common reply writers. The [object and symbol capture](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/rpc-objects.txt) shows one `WAIT` and one `PASSED` in the linked kernel.

## Building and testing the boundary

The old source enumeration assumed a flat kernel directory. A build that discards directory components would turn the four new handlers into the same object filename. The [source list](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/kernel/sources) specifies compilation order and optional device models. The [selector](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/host/kernel_sources.py) checks for missing and duplicate entries. The [build](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/build.sh) retains the path under `out/k` and audits the objects selected for the link. Thus the display and GPU implementations produce `out/k/kernel/display/rpc.o` and `out/k/kernel/gpu/rpc.o`. Their measured text sizes were 4,054 and 2,393 bytes respectively.

Clang can emit all the project headers reached while compiling a source file. The [import check](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/book/kern/devloop/host/graphics_imports.py) resolves those paths before testing them. The two existing public process contracts, `start.h` and `ucall.h`, are explicitly allowed. Private kernel headers are forbidden for the audited Presenter and shared graphics sources. A negative fixture includes the private Screen header through an intermediate header. The fixture must fail the check.

Before extraction the path was `panel.c → kernel/screen/scanout.h → kernel/surface/surface.h → kernel/bench.h`. The new path is `panel.c → shared/graphics/panel.h → cover.h, marks.h → shared/types.h`. In the kit directory after the host suite, the two checks can be repeated independently.

```sh
python3 host/graphics_imports.py out/graphics.d
python3 host/graphics_imports.py out/private.d
```

The first succeeds silently. The second printed the following diagnostic.

```text
private kernel header in graphics code: out/../kernel/screen/scanout.h
```

This checks compile-time dependencies. Permission checks must still be exercised by requests from different callers.

Removing an include can reveal real dependencies elsewhere. The [first test failure](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/boundaries.txt) was in the Surface host fixture. It directly invokes private loan operations, yet obtained their declarations only through the user painting implementation. The test now includes the loan interface itself. A [second failure](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/rpc.txt) showed the kernel rotation code had received page allocation declarations through the damage header. The rotation implementation now includes its own kernel dependency. Adding the old include back into the shared header would have concealed both mistakes.

## Replication and remaining work

The [directory move](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/paths.txt) and the [subsequent contract extraction](https://github.com/wesen/2026-12-24--f12-os/blob/cd945453344b1a2aa82cb25a42dba72839585b27/ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/sources/private.txt) each passed all 63 QEMU checks across rendering, display behavior and recovery from a stuck engine. Only the simulated configuration booted. The hardware configuration was compiled and linked in each trial. The F12 remained off. These tests establish software behavior in the tested configurations. They do not measure physical presentation latency, prove device retirement on Intel hardware or demonstrate a speedup.

From the project root at `cd94545`, use the configured build host.

```sh
tools/far.sh run 'sh host/scenecheck.sh'
bash ttmp/2027/01/01/F12-KERNEL-GRAPHICS--graphics-kernel-modules-and-service-extraction/scripts/14-build.sh
```

The first command checks event replay, picture ownership, the import boundary and randomized geometry. The second repeats those checks in a fresh directory, builds both targets and boots the simulated guest. As an exercise, inspect `out/graphics.d` and `out/private.d` in the build directory and find the first dependency that causes rejection.

The next ownership question concerns writable memory. A valid image key can identify the right publication even when a producer still has permission to modify its bytes. A CPU painting contract must restrict writes to an available slot, withdraw that permission before publication and retain each source through its last reader. Kernel directory structure alone cannot establish those properties.
