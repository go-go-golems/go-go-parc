---
title: Native scene execution and scoped image reads in Glimmung
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-30
repo: /home/manuel/code/wesen/2026-12-24--f12-os
revision: ae80d60933d75ed51d463f5aa66fd57f68e9cd6d
ticket: F12-COMPOSITION
---

# Native scene execution and scoped image reads in Glimmung

A desktop can show the same producer in a main window and a small preview. In Glimmung, the producer can be a separate service. The desktop needs its current pixels, the GPU needs a stable source for the duration of a drawing, and the producer needs its buffers back. A layout may disappear before the GPU has finished. This article examines how F12-COMPOSITION phase F separates those lifetimes.

The implementation is in revision ae80d60 of F12-OS. Paths in the text are relative to `book/kern/devloop`. Start with the deterministic example in `host/surfacetest.c`. It runs the actual surface code with a simulated clock, memory and graphics operations. The independent laptop observations appear later.

## System overview

Classic is Glimmung’s tiled desktop. Its local HTML runs in Browser, a service embedding the Blink engine. Page hosts external web content in a separate process. A Classic scene describes a group of source windows and their placements on one output. Draw is the service that prepares native GPU commands. Surface is the kernel interface for allocating and presenting pictures and enforcing access to them.

An application owns a **surface**, a set of numbered image buffers called slots. The front slot is the producer’s published picture. A revision identifies the current content. The numeric surface handle can remain stable while a resize exchanges the backing allocation. The allocation identifier therefore answers a different question from the handle. A **parent** in this article is the Browser-owned output surface into which the executor combines the sources.

The service boundaries already separate application code, the local browser, external web pages and GPU execution. Moving the newly extracted scene executor into its own process would require a way to transfer Browser’s base pixels and the retained drawing state. This change keeps the native code in Browser. Its interface is a code boundary. The kernel remains responsible for enforcing memory access across processes.

An output label identifies a composed image and its matching input map. An input revision belongs to one producer. One output can use several input revisions. In the kernel the viewer field identifies the output receiving change notifications. It also records which parent the source has been bound to.

| Operation | Effect |
|---|---|
| Sample | Copy published pixels into Browser scratch memory, combining embedded child pictures into their parent rectangle if necessary. |
| Hold | Import the selected front for one GPU read after validating its identity. |
| Revoke | Remove the binding so a new read cannot start. |
| Retire | Release an existing import once the hardware no longer needs it. |

## Validation and execution

`user/browser/scene.h` contains Desktop. It accepts layout data in CSS coordinates, converts both rectangle edges to panel coordinates and checks bounds, the total area, source indices and effect arguments. It knows which actions correspond to a visible layout. It decides when to publish and which input snapshot to retain.

`user/browser/scene_executor.h` contains Executor. Its input is the validated layout, including ordered placements, source rectangles and a map from source identities to affected placements. It owns the output buffers, staging pictures, per-slot repairs and the drawing currently in progress. Its three main operations have different lifetimes.

| Operation | Input | Work |
|---|---|---|
| Bind | Validated layout and target bounds | Open the output if needed, gather distinct source handles and install the read set. |
| Execute | A frame start time | Acquire the current inputs, prepare the selected path and submit work. |
| Complete | The asynchronous drawing reply | Resolve the outstanding job and determine whether its result can be published. |

The browser can dispatch events while a drawing runs. A pending result keeps the job and its own copies of the information needed for completion. A ready result allows Desktop to publish. A rejected direct attempt can be retried with current copies. A hard failure closes the affected scene. Display layers and hit selection remain outside Executor.

## Installing a read set

Previously, looking up a source also changed its viewer. An output could replace another output’s subscription simply by looking up the same shared source. Publication of a label also cleaned up unused subscriptions. Input identity and resource authorization consequently changed in the same operation.

The new operation is `surface.scope`. A producer must first permit desktop reads of its published XRGB pictures. The local Browser chooses a subset for an output. In `kernel/names.c`, `w_scope` checks the calling service and obtains the current Draw identity from the kernel’s service table. A request contains an output number and source numbers. It cannot supply a process pointer.

```text
owner shares a surface
    → Browser validates placements and submits a read set
    → kernel validates the parent, shared sources and flattened parts
    → kernel binds the selected allocations to the output and Draw
    → subsequent frames may sample or hold the current published slots
```

In `kernel/surface.c`, `surface_scope` first builds a selection in a bounded table indexed by kernel surface entries. The table has one entry per possible surface. A source can appear repeatedly within the same parent. A source already bound to another parent is unavailable. The second pass installs the selected bindings and revokes entries that this parent no longer uses. An empty selection removes all its bindings.

The binding lives on the source allocation. An exchange replaces the storage behind a handle. A detach removes its owner. Both clear the binding. A new allocation at the previous handle needs a new binding. A copied image goes into a separate scratch buffer belonging to Browser. Before the kernel flattens embedded surfaces it checks their membership too. The direct path requires a linear published image with no nested pieces. It obtains the front slot and revision without copying the image.

## Acquiring a GPU reader

The [host test record](https://github.com/wesen/2026-12-24--f12-os/blob/ae80d60/ttmp/2026/12/30/F12-COMPOSITION--a-unified-retained-graphics-and-composition-architecture/sources/f-grant2.txt) includes the following line.

```text
job=1 output=3851 slot=0 read=3337 allocation=3337 revision=1742 front=0
```

Job 1 writes slot zero of output 3851. It reads slot zero of source 3337. Equal slot numbers name different memory because they belong to different surfaces. The source handle and allocation happen to have the same value in this record. The exchange test later makes them differ.

A lookup at the start of the frame is insufficient. Between lookup and submission the producer may have selected another front. `surface_hold` checks that Draw is the bound recipient and the active writer on the parent. It also checks the source’s current allocation, revision, front and outstanding reader. Only then can the graphics import refer to the storage for that slot. The read is associated with the parent’s write job.

## Revocation and retirement

Revocation ends permission to start a read. Retirement ends the hardware’s use of an already imported buffer. The host test removes the parent’s entire read set while a reader is active. A new lookup fails, while the old key and import remain live. This is necessary because the GPU can continue reading after a process changes its layout.

The same distinction applies on service death. When Draw exits, the kernel removes the binding. If a write remains active, reclamation waits for retirement. The fixture reuses the same C identity pointer to model a restart, lends it the destination again and checks that the previous read set is still unavailable. A fresh binding is required. Closing the parent also detaches its viewers.

## Verification and limits

From the repository root, the project’s remote builder runs the following test with Clang. Expect checks for parent exclusion, revocation, restart, exchange and retirement, followed by a successful exit.

```sh
tools/far.sh run 'clang -O2 -fno-builtin -Wall -Werror -o out/surfacetest host/surfacetest.c kernel/surface.c kernel/cover.c kernel/marks.c && out/surfacetest'
```

On the [generation 13 laptop](https://github.com/wesen/2026-12-24--f12-os/blob/ae80d60/notes/hw-runs/2026-12-30-composition-hw-f1.txt), a request from the diagnostic service received `only the local browser may bind a scene`. Page is excluded by the same identity comparison and by the local-only native build. The live rejection exercised the diagnostic caller. The restart and in-flight revocation tests used the host fixture.

With both Classic producers present, Browser used output 1538. After pausing Pattern, source 1026 stayed at revision 706 while Shaders advanced. Frame labels 222 and 223 each repainted one placement. A request after close returned `Expired Classic layout`. The stationary scene held label 255 for the entire four-second observation. The inspector then exercised a repeated source and the output closed successfully.

To repeat the hardware sequence use the matching kernel and Browser on the Framework in Classic. Run ticket scripts `18-authority.py`, `14-sparse.py`, `07-quiet.py` and `05-inspect.py` in that order from the repository root, each with the F12 address. In the sparse trace each row records the output label, source revisions, placement keys, number of placements painted and request bytes. The fourth field was 1 at both 222 and 223. Numeric surface handles vary with allocation order.

| Check | Evidence | Result |
|---|---|---|
| Parent exclusion | Host, surface_scope | A second parent failed the viewer comparison. |
| Concurrent reads | Host, surface_hold | The source hold field remains occupied through revocation. |
| Exchange | Host, surface_peek | Lookup failed at the old handle until a fresh binding. |
| Caller identity | Laptop, script 18 check | The diagnostic caller received a denial. |
| Idle publication | Laptop, script 07 | The label stayed at 255. |

The implementation supports one parent and one outstanding direct reader per source allocation. Multiple placements in that parent are supported. Independent simultaneous parents, transferable subgrants and an isolated native executor process remain outside this implementation. They would require a different representation for concurrent recipients and a concrete consumer for the extra ownership boundary.
