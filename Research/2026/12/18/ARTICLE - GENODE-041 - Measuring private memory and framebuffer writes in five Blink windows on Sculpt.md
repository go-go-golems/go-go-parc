---
title: "Measuring private memory and framebuffer writes in five Blink windows on Sculpt"
created: 2026-12-18
type: article
status: active
tags: [article, genode, chromium, blink, sculpt]
tickets: [GENODE-041]
---

# Measuring private memory and framebuffer writes in five Blink windows on Sculpt

The eighth measured Monitor image changed 36 of its 768 rows. Its Blink client copied 115,200 bytes into the GUI framebuffer. The single rectangle submitted for display covered 549 rows, the equivalent of 1,756,800 bytes. Skia had already produced an entire 2,457,600-byte image. All three numbers describe the same update. The difference between them identifies where selective presentation helps and which costs still need work.

This study follows the five graphical applications from the previous Sculpt desktop, then includes a sixth client launched from the developer console. Across 72 measured presentations the clients copied 27,059,200 bytes to their framebuffers, 84.71% below the area of 72 full images. They omitted 34 refresh calls. A smaller backing unit for Chromium's allocator saved 2.5 MiB per window at the first observed page occupancy, almost exactly the cost of each private raster image. The five original clients together used 717.81 MiB in a later operator snapshot, up from 712.21 MiB in the earlier deployment. The measurements establish a reduction in framebuffer writes and a reduction in backing for a fixed page population. They do not establish lower total RAM consumption or faster visible interaction.

![Monitor displays thirteen child processes beside the developer console](_assets/genode-041-monitor.png)

*Figure 1. The integrated guest before launching the additional JavaScript project. Monitor shows thirteen Fleet children and 968.0 MiB of used RAM at this instant. The text panel on the right belongs to an independent Blink client. Figure 3 shows the same desktop after adding a worker and a view.*

## 1. Two processes behind a window

Open Monitor in Atlas and watch the table of applications. There is a row for `monitor` and another for `monitor_ui`. The first is the JavaScript worker. It requests a report from the application manager and makes the response available to its user interface. The second is the client that draws the table. It has a DOM, a V8 context, a Blink document and a native Genode view. Time passes even when no one is typing. Updating the displayed report exercises both processes and also gives us a recurring workload for the display experiment.

This separation extends across the desktop. Notebook can keep the operation that saves a revision in its worker while the view manages the editor selection, caret and pending visual changes. A headless application such as Indexer has no corresponding Blink client. The distinction affects the cost of installing an application. It also determines where to measure. A query about the cost of drawing a new row begins in `monitor_ui`. A query about how much content crossed the reporting interface begins in `monitor` or the manager.

The desktop in this experiment runs on Genode's x86-64 base-hw kernel under QEMU with KVM. The operating system uses components that acquire services through sessions. A component with a Gui connection can obtain a drawing buffer and create views. A different component can implement a Report service and receive requests through it. The parent chooses which session requests to route and to whom. The name of the binary alone tells us very little about the resources a particular program instance can access.

The Fleet policy records this division directly. It starts a worker using a common `js_service` binary. When the package declares a window, the policy adds a child named after the application with the suffix `_ui`. The selected binary is `blink_window`. Its Gui session goes to a parent service. A Report session with the label `call` goes to the worker for that specific application. The worker's other routes depend on its package. These decisions let several applications use the same window implementation while submitting requests to different workers.

```mermaid
flowchart TD
    F[Fleet manager] -->|configuration| I[Genode init]
    I -->|start| W[Monitor worker]
    I -->|start| U[Monitor Blink client]
    I -->|start| T[Tasks worker]
    I -->|start| V[Tasks Blink client]
    U -->|Report call| W
    V -->|Report call| T
    U -->|Gui| G[Native GUI views]
    V -->|Gui| G
    A[Atlas shell] -->|placement and focus| G
    W -->|inspection| F
```

The two arrows labeled Report describe separate sessions. A window has no need to parse another application's document or acquire its graphical buffer. A crash in a renderer has a process boundary. Recovery still requires the supervisor to observe the exit and decide what to restart. The service and its view can have related lifecycle policies even when their address spaces are separate.

### How an application state update reaches the screen

The native interface lives in `repos/gems/experiments/services/include/channel.h`. A client obtains the dataspace of a Report connection and attaches it to its local region map. A dataspace is a memory object. Attaching it makes some or all of it accessible through a range of virtual addresses in the caller. The client writes a serialized request to this shared memory and submits its length. The client records a pending request, so a subsequent send cannot silently reuse the same storage while a reply is outstanding.

A signal announces that a response may be ready. The receiver obtains the actual response length and compares it with the attached buffer size. It copies those bytes into private storage, clears the pending flag and calls the handler. This order matters. The handler can issue another request without the original message being overwritten while it is still being parsed.

For a window the handler calls `blink_state("state", value.data(), value.size())`. The renderer delivers that data to the application running in the document. The native client then calls `paint()`. Input takes another path through `Document_input::dispatch`. It translates key presses, pointer movements, button changes and focus events into the operations exported by the renderer. After processing the input batch the window also calls `paint()`. Two signals can lead to equivalent visible output. For example, an input event can change only internal state, or a worker can acknowledge an operation whose result is already visible.

Studio also pumps scheduled work periodically. Its timer callback enters libc and runs `blink_pump()` for Studio documents. A timer callback by itself does not call the window's `paint()` method. Scheduled work can cause a request and a subsequent reply, and that reply can trigger a presentation. This distinction prevents an incorrect inference from the timer period to a supposed frame rate. The measurements in this chapter count calls that actually reached the presentation path.

There are three distinct events in this discussion. A request or input signals work to the application. Rasterization computes pixels. Publication updates a buffer that the GUI service can read. A fourth event occurs when the changed content becomes visible on the host's display. The experiment records selected intervals within rasterization and publication. It leaves request latency, compositing and final visibility to separate instruments.

## 2. What the Chromium clients share

The shell and application windows use code built from Chromium sources. A Studio window links the local document renderer archive into a native Genode program. Each window loads an HTML package with its own application code. Blink provides the document and layout implementation, V8 runs the code bound to that document, and Skia paints the result into memory. A service written for the standalone V8 runtime does not have to start Blink to perform a background operation.

The term *sharing* needs an object and an owner. Source files, an immutable executable, mapped pages, runtime data structures and a live browser document all admit different kinds of reuse. The deployed system supplies one window executable and uses common resources by name. The loader can reuse immutable content. The software inside the process can still allocate private buffers while it reads those resources. To claim a particular physical sharing ratio we would need to trace the backing objects through the loader and each consumer. The child usage report does not supply that trace.

| Resource | Where its identity comes from | Consequence for this experiment |
| --- | --- | --- |
| Window executable | Fleet chooses `blink_window` for each graphical client | A single relink changes every client in the next image |
| Document package | The application's routed package and local files | Two clients may run entirely different UI code |
| ICU data and Blink resources | Names passed to the renderer at startup | Common input does not determine private memory use |
| Active application pointer | Process-local state in `document.cc` | Renderer callbacks select one active application |
| PartitionAlloc pool | One process-local managed region with backing objects | Every window pays for its own occupied chunks |
| GUI framebuffer | The Gui connection and its buffer allocation | Publication changes only the selected session |
| Private raster | The new Studio window member | Every live Studio view incurs one extra image allocation |

### Why keeping separate processes was a consequential choice

The renderer declares `Application* app = nullptr;`. This declaration in `renderer/document.cc` defines the selection mechanism for several callbacks. The application owns an exit manager, platform state, binders, a scheduler, the Blink page and frame, and persistent V8 handles. The frame client can route a JavaScript request through `app->callbacks`. A callback does not accept a separate application identity and look up a per-document route.

The platform startup code initializes the command line and feature list, opens ICU data, starts a thread pool, initializes Mojo, initializes Blink and creates a main-thread scheduler. A renderer serving multiple windows could amortize some of that work. A second call to the existing entry point cannot supply the required ownership semantics. The question becomes which parts of initialization are process-wide, which are associated with a document, and how the renderer selects the correct document on every callback, including a delayed one.

For a concrete example, consider closing Tasks while a reply to an earlier request is still pending. In separate clients, destroying the old window retires its Report and Gui sessions with the client. A shared renderer would need enough information to reject a reply addressed to a previous lifetime of a document. It would need to detach that document's input callbacks and release persistent handles without invalidating Monitor. A process-wide failure would affect every document it serves. These changes extend into service routing and supervision.

The native frame client states its trust assumption directly in `document.cc`.

> Only the top-level trusted application uses this client. A web browser loading arbitrary origins must never attach this binding.

The applications in this study are local Studio packages. A window displaying ordinary remote web pages has a different authority requirement. Giving it a callback that submits commands to a local application would change the boundary. A reduction in memory use alone cannot justify that change.

The experiment therefore retains one document per process. It changes how much private backing a window requires to run the same renderer and how much data it publishes when the pixels change. It makes no claim that a shared renderer has been implemented or that an independent process for every document is optimal. The result is useful for evaluating that later choice because it quantifies a cost we can remove while retaining the existing ownership model.

## 3. Reading a Genode memory report

A report from the nested init contains a child name, binary, version and numeric identity followed by records for RAM and capabilities. The GENODE-035 reference contains this record for Tasks.

```text
+ child tasks_ui | binary: blink_window | version: 2 | id: 3
  + ram  | assigned: 768M | quota: 797881352 | used: 144448K | avail: 649966600
  + caps | assigned: 2048 | quota: 1398      | used: 140     | avail: 1258
```

The RAM in the used field is 144,448 KiB. Dividing by 1,024 gives 141.0625 MiB. The child received a larger assignment. Some of that assignment supported the sessions and services used during setup. The quota and available figures describe the balance at the time of observation. When reproducing the experiment, use the raw record as the authoritative value for each column. A process name that persists across a restart can acquire a different numeric identity and a different set of balances.

Capabilities are references that convey authority to use objects or services. The cap count in this report is an accounting quantity for a protection domain. Allocating another backing dataspace can consume another capability. A design that halves the bytes in a common allocation may therefore place more pressure on the child's capability quota. Reducing RAM alone is an incomplete optimization criterion.

| GENODE-035 window | Used RAM in MiB | Used caps |
| --- | ---: | ---: |
| Tasks | 141.062500 | 140 |
| Files | 140.750000 | 138 |
| Monitor | 147.996094 | 159 |
| Notebook | 141.390625 | 142 |
| Console | 141.011719 | 140 |
| Total from the raw records | 712.210938 | 719 |

All five windows together had an assigned RAM budget of 3,840 MiB. The table sums the used fields for the same five children. It excludes their workers, the manager, Records, the shell, the compositor and other system services. It also excludes memory that the Linux host uses to run QEMU. The five-child total answers a narrow question about child accounting. Two snapshots taken at different times in the same boot can give different answers.

The new deployment policy assigns 704 MiB per window and retains the 2,048-cap assignment. The difference in assigned RAM is 64 MiB per window. It would be a mistake to count this as a measured saving. Changing an assignment can permit additional children to start by fitting their budgets within the parent's budget. The actual used balance has to be measured separately. The new deployment also changes some application code and can start additional children. The comparison later in this report selects the same five names and keeps the other children separate.

### A repeatable way to select the records

The existing Monitor source in `workspace/studio/apps/monitor/report.ts` exports `children(text)`. It recognizes child records and converts the units in the RAM field. The host analysis imports this same function with Node. This removes a common source of error when the person writing the report uses a slightly different interpretation of the raw units from the one displayed on screen.

```typescript
const baseline = children(before).filter(x => x.name.endsWith("_ui"))
const later = children(after)
const rows = baseline.map(old => {
  const matches = later.filter(x => x.name === old.name)
  if (matches.length !== 1) throw Error("Check application lifetime")
  const current = matches[0]
  return {
    name: old.name,
    deltaMiB: current.mib - old.mib,
    deltaCaps: current.caps - old.caps,
  }
})
```

A positive delta in this sketch means the new child used more. Summing values before rounding preserves exact multiples of KiB. The complete measurement script also joins presentation records by child name. It checks that the sequence starts at frame one and increases without gaps within each measured lifetime. A restart begins a new lifetime, so the input to this particular analysis ends before the first replacement of a measured client.

## 4. Why one accessible page can cost two mebibytes

The memory allocator in this experiment has to satisfy a virtual layout expected by Chromium. PartitionAlloc asks the port for a regular aligned pool. It subsequently makes parts of this range accessible, can withdraw access to other parts and can discard complete superpages. The address range is part of the allocator's interface. A client can reserve a large regular interval without needing a contiguous RAM allocation of that size.

The Genode implementation creates a region map. A region map associates portions of an address range with dataspaces and offsets. The implementation obtains the map's dataspace and attaches it to the process so that an address in the process can refer through this managed region to one of its backing objects. The managed region is larger than the requested pool because the ordinary outer attachment supplies page alignment. The interior base must be aligned to the size of the regular pool.

| Quantity | Size | Reason |
| --- | ---: | --- |
| Page | 4,096 bytes | Independent accessibility and detachment |
| Superpage | 2,097,152 bytes | Whole-superpage operations expected by the allocator |
| Pool | 536,870,912 bytes | Size of the regular reservation in this port |
| Outer window | 1,073,737,728 bytes | Room for a pool plus at most one pool minus one page of leading alignment |
| Candidate backing unit | 524,288 bytes | Four independently backed regions per superpage |
| Bitmap | 131,072 bits | One bit for each page in the pool |

Let the start of the outer mapping be `s`, the pool size be `P`, and the page size be `p`. The base is the least multiple of `P` that is greater than or equal to `s`. Because `s` is already a multiple of `p`, the maximum prefix is `P - p`. The sum of that prefix and the pool is `2P - p`. The virtual interval is consequently almost one GiB. The size of that address interval is a property of the layout. It does not require one GiB of backing storage.

The pool keeps one bitmap bit for each accessible page and a table of capabilities for backing dataspaces. A page that is present has a mapping at its prescribed virtual address. That mapping refers to a page-sized portion of one backing object. Genode detaches a complete attachment at a time. The original source explains the reason for keeping individual page attachments.

> Keeping them page-sized lets us remove a suffix or an interior page without disturbing other threads' pages.

In the original implementation one backing object covered a 2 MiB superpage. The first request for a page in that superpage allocated the entire backing object. Additional pages in the same superpage reused that object through other offsets. A single accessible page therefore required one 2 MiB dataspace even when the other 511 pages remained inaccessible.

The new policy subdivides the storage. The virtual location of a page stays fixed. A chunk covers 128 pages and a superpage contains four chunks. In the example below the accessible pages have indices 0, 1 and 511 within the same superpage. Two of the four possible backing objects are necessary.

```text
Page ranges          0 ... 127    128 ... 255    256 ... 383    384 ... 511
Accessible pages       0, 1           none           none           511

Previous backing     [                   2 MiB dataspace                  ]
Window backing       [ 512 KiB ]                                [ 512 KiB ]

Attachments           page 0                                          page 511
                      page 1
```

Both versions use three page attachments in this example. The previous version requires one backing capability, the window version needs two. Data storage falls by one MiB. A fourth live page in the second chunk would change the backing cost without changing the number of occupied superpages.

To quantify the effect, let `S` be the number of superpages containing at least one accessible page and `C` the number of backing chunks. After a completed allocation or release every occupied superpage contributes between one and four occupied chunks. The relationship is `S ≤ C ≤ 4S`. Under the old policy the corresponding charge for the backing dataspaces would be `2S` MiB. Under the candidate policy the backing occupies `C/2` MiB. The direct saving for that occupancy is `(4S - C)/2` MiB.

This is an accounting identity for a fixed set of accessible pages. It is particularly useful because two independent boots need not allocate pages in precisely the same pattern. The snapshot can evaluate the old storage policy against the pages that are actually live under the new one. It cannot predict whether the application would have reached the same occupancy at the same elapsed time under another allocator policy.

### Choosing the storage unit with a cap budget

Dividing the pool into smaller objects creates a resource tradeoff. A pool populated in every possible chunk places an upper bound on the number of backing capabilities. It is possible to reach this bound with far fewer than 131,072 accessible pages by leaving just one page active in each chunk. The bound therefore matters even on a system unlikely to use all 512 MiB of data.

| Backing unit | Maximum backing objects | Maximum bytes saved in one superpage with one live page |
| --- | ---: | ---: |
| 2 MiB | 256 | 0 |
| 1 MiB | 512 | 1 MiB |
| 512 KiB | 1,024 | 1.5 MiB |
| 256 KiB | 2,048 | 1.75 MiB |

The earlier clients had a quota of about 1,398 caps after setup. Their largest observed used count was 159. A conservative planning calculation adds that entire observed count to the full possible complement of 1,024 backing objects. The sum is 1,183. This calculation counts some existing backing twice and offers room for additional objects at that snapshot. It cannot guarantee that the process will always have enough caps. The 256 KiB candidate already exceeds the observed quota for backing alone. The 512 KiB size is the smallest power-of-two subdivision in this table that fits the planning calculation.

The same consideration affected the deployment policy. Assigning 1,600 caps instead of 2,048 would have left approximately 950 if the setup cost stayed near 650. That amount is smaller than the full backing bound. The team retained the larger assignment while modifying the RAM budget. This choice has a direct operational consequence for developers. A change to a service's quota can invalidate an allocator assumption even when the service currently uses a small fraction of its RAM.

The region map consumes metadata for attachments as well. The pre-existing constructor upgrades the region-map session with two metadata blocks per possible superpage. Each block carries 8 KiB of RAM quota and one cap in that calculation. The transfer is 512 blocks, or 4 MiB of RAM quota and 512 caps. The transfer precedes page population. Actual allocation of the service's slabs depends on use. The number of page attachments in the new design follows the same bitmap as before, so this experiment leaves the existing transfer unchanged. The transfer is a separate constraint from the backing-cap count and should be revisited in a study of near-full occupancy.

## 5. Implementing the change without altering the reservation

The relevant source is `repos/gems/experiments/blink/pool/pool.cc`. The default build still uses one backing object per superpage. The `blink_window` target adds `CC_OPT_pool += -DBLINK_WINDOW_POOL` to its makefile. Genode's per-object flags apply the option when compiling `pool.cc` for that target. The other consumers retain their default size, including the desktop shell. The distinction is per executable, so any program using another role of this same window executable also receives the smaller backing. The new presentation policy is restricted separately to the Studio role.

The pool implementation makes the different units explicit.

```cpp
constexpr unsigned long PAGE = 4096, SUPER = 2UL << 20, POOL = 512UL << 20;
#ifdef BLINK_WINDOW_POOL
constexpr unsigned long CHUNK = SUPER / 4;
#else
constexpr unsigned long CHUNK = SUPER;
#endif
constexpr unsigned long PAGES = POOL / PAGE, PER_CHUNK = CHUNK / PAGE;
```

The table now contains `POOL / CHUNK` capabilities. Empty entries indicate that the corresponding objects need no backing. The capability table occupies storage in the client even when no backing has been allocated. Increasing the maximum number of entries therefore has a small fixed cost independent of the actual number of dataspaces in use.

Given a page index `p`, integer division by `PER_CHUNK` selects the capability. Taking the remainder and multiplying by the page size gives the byte offset within that dataspace. The requested address within the managed map remains `base - start + p × PAGE`. The first two quantities change when the backing unit changes. The third does not.

| Page index | Window chunk | Offset in the chunk, bytes | Offset from the pool base, bytes |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 0 |
| 127 | 0 | 520,192 | 520,192 |
| 128 | 1 | 0 | 524,288 |
| 511 | 3 | 520,192 | 2,093,056 |
| 512 | 4 | 0 | 2,097,152 |
| 131,071 | 1,023 | 520,192 | 536,866,816 |

There is a useful review rule here. Every expression that converted a page to a backing index or a backing offset must now use the smaller unit. Every operation whose contract comes from the allocator's virtual layout must retain its original unit. A global substitution of `CHUNK` for `SUPER` would change the alignment test on whole-superpage discard and the quota transfer to the region-map session. Neither belongs to the storage subdivision.

### Population and rollback

The native pool API accepts aligned ranges in its active reservation. It first determines whether the requested address belongs to the pool. Some memory operations belong to other allocators, so an unrelated address has a distinct result. The API checks length, overflow, bounds and page alignment before calculating page indices. A mutex serializes mutations and protects the measurement snapshot.

The enable operation can straddle several chunks. Some pages may already be accessible. Some may require an attachment to an existing dataspace. Others may require both a new dataspace and an attachment. The implementation delays the bitmap update until the complete request succeeds. This order is crucial when the provider cannot allocate a new object or cannot attach it at the requested address.

```text
enable(first, end)
    for page in [first, end)
        if the published bitmap already contains page
            continue
        if attach(page) succeeds
            continue
        for earlier in [first, page)
            if earlier was absent from the published bitmap
                detach the newly installed mapping at earlier
        check unused backing from first through page, inclusive
        return failure

    for page in [first, end)
        if page was absent
            set its bit
    return success
```

Consider pages 126 through 128. Before this request, page 126 is already mapped. Page 127 can use the remainder of chunk zero. Page 128 needs another backing object. If allocation of the second object fails, rollback must preserve page 126 and remove the new mapping for page 127. If the second allocation succeeds but attachment fails, the new empty chunk must also be returned. The cleanup includes the failed page's chunk for precisely this reason.

The host fixture exercises both failures. It records which capability each simulated mapping uses and checks that no freed capability is still referenced. A check of the final count alone would be weaker. Keeping the wrong existing mapping while detaching a different one can leave the count unchanged. The fixture checks the exact address of the retained earlier page.

### Removing access and returning storage

Removing access to one page also raises an initialization question. When the page belongs to a dataspace retained by another page, its previous bytes still exist after detachment. A later attachment to the same offset could expose those bytes. The partial removal path zeros the page while it is still accessible, detaches it and clears its bitmap bit.

The whole-superpage path has a different contract. The native operation `genode_pa_zero` accepts aligned complete superpages. A whole superpage contains an integral number of chunks. Discarding the full superpage therefore empties every affected chunk. The implementation can release these objects and depend on the provider's initialization of newly allocated RAM. It leaves the full-superpage alignment requirement intact. It does not grant the same discard semantics to an arbitrary 512 KiB subrange.

The final step in either path is a check for occupied pages. A request for a partial range can intersect several chunks. For each intersecting chunk, the implementation asks whether any bit in that entire chunk is set. Genode's `Bit_array::get(index, width)` has exactly the required meaning. Its source describes the result as “Return true if at least one bit is set between index until index + width - 1”. Testing only the modified range would miss a live page outside that range and could free storage still in use.

### Measuring the old policy against the current occupancy

The first and twelfth presentations request a backing snapshot. The function counts valid capability entries and separately counts superpages containing at least one mapped page. The counts are taken within a single critical section. Logging happens after that section so console I/O does not extend the allocator lock. This distinction also prevents the output path from being invoked while the pool is locked.

The diagnostic record identifies the unit in its field name. A 512 KiB chunk contributes 512 to `backing_kib`. Each occupied superpage contributes 2,048 to `whole_kib`. The `chunks` and `supers` fields let the analysis verify those products independently. In the default host test, both backing sizes agree. In the window test, two isolated occupied chunks in different superpages produce the following output.

```text
PA backing_kib=1024 whole_kib=4096 chunks=2 supers=2
```

That record comes from the host fixture. It verifies the counting logic for a deliberately sparse pattern. The guest supplies a different population established by the running Blink document. The two observations answer different questions, and the report keeps them separate.

## 6. Where the pixels are produced

A Blink document contains a DOM and state used for style, layout and paint. A call to the local renderer accepts a writable pixel pointer and a stride in bytes. The front end selects the dimensions at startup. For Studio, the fixed client area is 800 by 768 pixels. Each pixel occupies four bytes, so a packed row occupies 3,200 bytes. One image contains 614,400 pixels and occupies 2,457,600 bytes, or 2.34375 MiB.

The source of `blink_paint` constructs an `SkImageInfo` with a BGRA 8888 format and opaque alpha. It validates the row stride and wraps the caller's memory in an Skia surface. Blink updates the local frame view through the paint phase. The client obtains a paint record from the view, clears the canvas to white and replays the record. The destination holds the rendered image when the call returns successfully.

```cpp
auto surface = SkSurfaces::WrapPixels(info, pixels, stride_bytes);
// The renderer checks the surface and advances the Blink lifecycle.
cc::PaintRecord record = view.GetPaintRecord();
SkCanvas* canvas = surface->getCanvas();
canvas->clear(SK_ColorWHITE);
record.Playback(canvas);
```

This excerpt omits the error checks and first-paint diagnostic. The explicit clear explains why handing the renderer the previous framebuffer destroys its usefulness as a previous image. Even unchanged final pixels may have been overwritten while painting intermediate content. The native code must either retain the previous image elsewhere, render into another surface, or obtain a reliable damage signal before drawing.

The previous Studio path handed Skia the framebuffer and refreshed the entire rectangle after a successful paint. No extra publication copy was needed. This is an important advantage of that path and a constraint on any timing comparison. A microbenchmark pitting a full memcpy against a selective copy can teach us about two publication strategies for an existing image. It cannot directly estimate the old client's time because that client painted directly into the destination.

The new client allocates an `Attached_ram_dataspace` for Studio. It obtains the original GUI mapping once, validates that this mapping covers the full image and allocates the private raster with the same extent. The Genode helper owns the allocation and attachment together. The first presentation copies all rows, even if the initial framebuffer bytes happen to match the new image. Subsequent presentations can compare against the retained destination.

```mermaid
flowchart TD
    A[Input batch or application reply] --> B[Run pending Blink tasks]
    B --> C[Advance lifecycle and obtain paint record]
    C --> D[Skia clears and paints private raster]
    D --> E[Compare corresponding visible rows]
    F[Published GUI framebuffer] --> E
    E -->|different| G[Copy row and extend bounds]
    E -->|identical| H[No write for that row]
    G --> I[Finish row scan]
    H --> I
    I -->|one or more changes| J[Refresh enclosing interval]
    I -->|no changes| K[Return without GUI refresh]
    J --> L[Compositor marks session views dirty]
```

There is an important lifetime constraint on the destination. The Nitpicker framebuffer service implements `dataspace()` by calling `_buffer_provider.realloc_buffer(_mode)`. A second request for a dataspace can change the underlying texture. The earlier GENODE-015 experiment found this behavior while testing a second attachment. The Studio implementation retains the original mapping throughout the fixed-size window lifetime. It allocates its separate raster from RAM through the component's environment. A future resizable window would have to validate its new mappings and invalidate the retained-image assumption on every replacement.

### The cost of a private image

The new raster is large enough to matter in a memory study. Five clients require exactly 12,288,000 bytes of image payload, or 11.71875 MiB. Additional costs arise from ownership, mapping metadata and capabilities. For a single client, a modeled backing saving of 2 MiB is insufficient to cover a 2.34375 MiB surface. A modeled saving of 2.5 MiB covers the image payload with 160 KiB left before other costs. These relationships give us a way to interpret the later occupancy counters without assuming that the two effects cancel.

The choice to use a private image also changes where the renderer writes. The clear and paint operations now target process-owned memory. Only selected rows reach the session's framebuffer. Every new client still needs a raster. No document inspects another document's pixels. The scheme does not rely on synchronized cross-client access or a compositor protocol change.

## 7. Comparing rows and refreshing damage

The new helper is a production version of the GENODE-014 row experiment. The trial implementation accepted callbacks for comparison and copying. The native client always works with ordinary CPU-accessible memory and uses `std::memcmp` and `std::memcpy`. Keeping the helper beside the application lets a clean source checkout compile the target independently of the separate documentation repository. The host tests include this exact header.

The function receives a destination, a source, the number of visible bytes in a row, the source stride, the height and an invalidation flag. The destination is packed. The source stride can exceed the visible width. The host tests change a source padding byte to confirm that padding does not produce visible damage. Studio uses equal row length and stride, but the test covers the stride contract inherited from the earlier experiment.

```text
changed = { first = height, past = 0, rows = 0 }
for each row i in [0, height)
    source = source_base + i × source_stride
    destination = framebuffer_base + i × visible_row_bytes
    if the previous image is valid and the visible bytes are equal
        continue
    copy the visible bytes from source to destination
    if this is the first changed row
        first = i
    rows = rows + 1
    past = i + 1
```

The result carries two independent measurements. The number of changed rows determines how many bytes the helper copied. The difference between the first changed row and the exclusive past-last index determines the height requested in the GUI refresh. The code sends at most one refresh per presentation. An unchanged frame has no refresh and its serial record reports zero for both bounds.

| Changed rows in one 800 × 768 image | Bytes copied | Rows in the requested rectangle | Refresh calls |
| --- | ---: | ---: | ---: |
| None | 0 | 0 | 0 |
| Row 0 | 3,200 | 1 | 1 |
| Row 767 | 3,200 | 1 | 1 |
| Rows 120 through 139 | 64,000 | 20 | 1 |
| Rows 0 and 767 | 6,400 | 768 | 1 |
| All rows | 2,457,600 | 768 | 1 |

The two-edge example illustrates a limitation of one enclosing rectangle. The framebuffer receives 6,400 bytes. The refresh describes all 614,400 pixels. Additional rectangles could reduce that area, but transmitting each one through its own operation adds calls. The right comparison would include both the interruption cost of additional calls and the amount of compositing work that those calls actually avoid. The current policy chooses one rectangle because it requires no new protocol or batching behavior. The measured area provides evidence for deciding whether that policy deserves revision.

### Why skipped rows remain correct

At the beginning of the first presentation, there is no usable invariant about the GUI buffer contents. Full invalidation copies all visible rows. After that copy, the destination agrees with the first private image over every visible byte. This property supplies the base case for the remaining presentations.

Assume that before a later publication the destination contains the last published image. Consider one row of the new private image. If the visible bytes compare equal, skipping the copy leaves the destination equal to that new row. If they differ, the full-row copy makes the destination equal to the new row. Applying the same argument to every row establishes equality over the image after the scan. Every copied row lies inside the range starting at the first copied row and ending just before the exclusive past-last index. If no row was copied, the destination was already correct.

This argument depends on the image extents, stable mappings and control of the destination while publishing. It explains equality at the completion of the scan. It gives no atomicity guarantee to a concurrent reader of the buffer. It does not establish tear-free scanout, absence of blits while moving a desktop window, or the visual correctness of a separate window decoration. Those questions require observing the compositor and the display path.

### What a refresh asks the compositor to do

In Nitpicker, `Framebuffer::Session_component::refresh` calls `_view_stack.mark_session_views_as_dirty(_session, rect)`. The view stack examines the views belonging to the session. It converts the requested rectangle to view coordinates using the view position, the buffer offset and the session's panning. It then intersects this region with the view geometry and refreshes the appropriate portion.

The application submits a rectangle in its own buffer coordinates. It has no reason to include the desktop position of its window. Conversely, the amount of work the compositor ultimately performs can depend on the location and visibility of the window, other views and the subsequent handling of dirty regions. Multiplying the submitted area by four provides a convenient byte-equivalent measure for comparison with the framebuffer rows. It is not a measurement of compositor memory traffic.

The comparison itself has a cost. Two equal rows require examining the visible bytes to establish equality. A difference near the beginning of a row permits an earlier decision. The full row is still copied if any visible byte differs. A zero-copy frame can therefore require substantial reading. The experiment counts output writes and refresh area and records elapsed time around the publication code. It does not infer total memory bus traffic from the changed-row count.

## 8. Exercising the implementation on the host

There are two useful tests before packing a guest image. One checks the safety of the allocator's bookkeeping across boundary conditions, including denied allocations. The other checks byte equality after publication. The ticket supplies a driver, `scripts/check.sh`, that compiles both with g++ in C++20 mode and enables warnings as errors. The standalone tests require a Genode source checkout but do not boot the kernel.

The allocator fixture compiles the same `pool.cc` as the window. It supplies minimal test definitions for the Genode services used by that source. The simulated RAM allocator associates an identity and size with each capability. The simulated region map records the attachment address, capability identity and offset. A writable anonymous Linux mapping supplies memory for the production partial-clear operation. This fixture is useful for detecting a wrong offset, an orphaned attachment or a capability freed while still in use. It cannot establish the behavior of a Genode pager or the actual cost of a kernel invocation.

The test runs twice. Once it compiles the default policy and once it enables the per-window flag. Each run checks the first chunk boundary, the final page of the whole reservation, a partial clear with an occupied neighbor, a complete superpage discard and final release. It also exercises failure during allocation and failure during attachment. The two final sparse snapshots had the following values.

| Host fixture | Chunks | Occupied superpages | Actual backing in KiB | Whole-policy backing in KiB |
| --- | ---: | ---: | ---: | ---: |
| Default | 2 | 2 | 4,096 | 4,096 |
| Window | 2 | 2 | 1,024 | 4,096 |

The test positions are defined relative to the chunk boundary in each build. This is a functional boundary test. It intentionally does not simulate a distribution of real requests. For a comparison against a constant live page population, the guest's direct occupancy estimate is stronger.

The publication fixture checks the first presentation with matching initial memory, repeated unchanged images, both individual edges, simultaneous edge changes, contiguous interior changes and an all-row change. It performs the sequence with a packed source and with one extra pixel of stride. It compares the completed destination against the visible source bytes after each operation. The damage assertion checks both the bounds and the exact number of copied rows. This combination prevents a result that names the correct bounding rectangle while copying the wrong rows.

### A measured negative result

The timing experiment alternates the execution order of a full memcpy and the production row helper across twelve samples per pattern. Twelve follows the earlier GENODE-015 per-policy sample count. Both implementations operate on a prepared image and separate destinations. The source changes one byte at the start of each selected row. This makes early inequality easy to detect. The tests check complete destination equality after the paired timed operations. These checks can influence cache state on subsequent samples.

| Changed rows per sample | Full bytes across 12 | Selective bytes across 12 | Mean full copy in ns | Mean selective in ns |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 29,491,200 | 0 | 137,278 | 133,824 |
| 1 | 29,491,200 | 38,400 | 137,639 | 130,594 |
| 768 | 29,491,200 | 29,491,200 | 131,143 | 140,479 |

The dense case published the same number of bytes with both methods. The selective path took 9,336 ns more per image on average in this run. In the one-row case it wrote one part in 768 of the full-copy volume. The mean time fell by 7,045 ns. The relative reduction in elapsed time was far smaller than the reduction in bytes written. Equality testing, memory locality and loop overhead still matter even when writes are rare.

These are short host observations. They do not determine whether a user experiences a faster editor or how much CPU the Genode process uses. The previous Studio path had no separate memcpy. Its relevant comparison would include full direct rasterization and a refresh under the same sequence of events. A controlled version of that comparison could repeatedly replay a recorded sequence under both paths in an otherwise identical guest, measure CPU and scheduling, and time a visible change independently of the client.

The earlier browser trial illustrates why that control matters. GENODE-015 measured twelve full updates totaling 45,809,664 written bytes and twelve selective updates totaling 20,160,512 bytes. Its median key-to-visible-change bounds were 48–78 ms for the full path and 60–98 ms for the selective path. Host I/O pressure varied during the trial. That browser used a different window size and already had an image to publish. Its result is evidence for the value of measuring both operations and latency. It is not a timing baseline for the Studio client.

## 9. Rebuilding and identifying the guest

The measured executable was linked from the local Genode source tree and a previously compiled, source-built Chromium document archive. The build did not recompile Blink, Skia, V8 or the rest of Chromium. The ticket changes the native code that gives the renderer its destination and the native code that supplies a regular allocator pool. The renderer's existing exported interface is sufficient for both. The distinction matters when reproducing the work on a machine that has only the repository checkout. A local Chromium archive and the prepared Genode build directory are prerequisites for this particular relink command.

The GENODE-023 window script runs the Genode build for the staged `blink_window` package. It points the build at the working source tree and selects the x86 cross-toolchain. It runs one compilation job at a time. The target makefile links `libdocument.a` and generates a link map. The two compilation records for `main.o` and `pool.o` show that both modified translation units were rebuilt. Inspection of the resulting pool object found the allocation operand `0x80000`, or 524,288 bytes. This check matters because a successful build can still use a stale object or the default policy. The guest's own chunk-count products independently verify the window policy at runtime.

The first compile failed. A helper header introduced a global `Local` namespace before the GUI headers, where a name from `Genode::Local` also participated in lookup. The compiler reported an ambiguous reference in the input session client. Naming the helper's namespace `Blink_window` removed the collision. The second build completed the link. This choice lets the header stand alone in the host tests without relying on the include order in the native application.

The integrated image includes the new window, the other native services and the web packages developed in the accompanying tickets. The GENODE-036 packaging script staged the Fleet deployment, checked its configuration, packed the Sculpt image and checked its contents. The image log reports a check of 28 ELF files and depot paths for Qt. The window's listed dynamic dependencies were expat, the Genode loader, libc, libm, NSS and the C++ standard library. The image used source-built local Blink components alongside the prepared Genode depot. There is no Qt WebEngine program in the measured presentation path.

| Artifact | Recorded identity |
| --- | --- |
| Native Genode change | `6aece81f048bcbe87d4949807b61ec478bbfb4d4` |
| Window SHA-256 | `c674ec5e0a174793858caf73a5c0aa52a931798c324a00b81d8e3b13d0b718c8` |
| Integrated image SHA-256 | `585eccf76b0551a6258531936d21868e26d6829b3596394c9593b8aefcf950b3` |
| Guest | x86-64 base-hw, QEMU/KVM, two virtual CPUs, 12,288 MiB with memfd |
| Client geometry | 800 × 768 pixels, 3,200 bytes per visible row |
| Captured desktop | 1,920 × 1,080 pixels |

The build digest identifies the image as a whole. Other tickets changed the shell, services and packages in that image. A checkout of just the native window commit does not reproduce those independent changes. The separate executable digest identifies the component measured here, and the operational evidence identifies the workload used in the comparison.

![Atlas Library shows seven installed applications with Files and Console behind it](_assets/genode-041-library.png)

*Figure 2. This earlier capture shows the application library before Monitor was added. Indexer, Pulse and Web have worker roles. Notebook, Tasks, Files and Developer console contribute windows. The Atlas menu and desktop chrome are outside the per-window row counters.*

### What the instrumentation observes

The native client times its first twelve presentations. It calls the existing timer connection immediately before `blink_paint`, after that call succeeds and after row comparison, any required copies and the optional refresh. It samples the pool after reporting frames one and twelve. The client stops timing after this interval while continuing the same presentation algorithm. This bounded sample avoids ongoing serial output during ordinary interaction. It emphasizes startup, initial data arrival and early input. It cannot establish what fraction of an hour of editing will produce unchanged images.

The `raster_us` interval includes work performed inside `blink_paint`, including the lifecycle update and paint record playback. The preceding explicit message pump is outside that interval. The `publish_us` interval includes comparison, copying and any refresh call. A timer reading can include time during which another thread ran. The serial logging and pool snapshot are outside the timed operations but may affect subsequent scheduling. Neither number is a thread CPU counter.

Here is the eighth presentation from the Monitor client in the archived serial excerpt.

```text
[init -> runtime -> fleet -> monitor_ui] PRESENT frame=8 rows=36 first=122 past=671 raster_us=4055 publish_us=979
```

The client copied `36 × 3,200 = 115,200` bytes. The rectangle extends from row 122 through row 670, inclusive. Its coverage is `(671 - 122) × 3,200 = 1,756,800` byte equivalents. The client spent 4,055 microseconds inside the measured raster interval and 979 microseconds in the publication interval. The record has no screen timestamp. Deriving a key-to-display latency of 5,034 microseconds from these fields would omit the queueing, application work and compositor work outside both intervals.

## 10. Guest results for the original five applications

Each original process contributed twelve consecutive presentations, including its first fully invalidated image. The serial excerpt contains one allocation snapshot for each of frames one and twelve. The analysis verifies complete sequences, the first invalidation, the bounds of each rectangle, the products of object counts by allocation sizes, and the correspondence between process names and the operator's report. It also checks the sixth client separately.

| Client | Frames | Unchanged | Copied bytes | Refresh area in byte equivalents | Raster sum in ms | Publication sum in ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Notebook | 12 | 4 | 7,033,600 | 8,828,800 | 231.098 | 31.522 |
| Tasks | 12 | 8 | 3,100,800 | 4,915,200 | 89.830 | 78.947 |
| Files | 12 | 5 | 3,696,000 | 9,465,600 | 220.354 | 39.054 |
| Console | 12 | 9 | 4,384,000 | 4,969,600 | 92.006 | 13.152 |
| Monitor | 12 | 1 | 5,440,000 | 12,038,400 | 104.115 | 12.616 |
| Five clients | 60 | 27 | 23,654,400 | 40,217,600 | 737.403 | 175.291 |

Sixty full images cover 147,456,000 bytes. The helper copied 23,654,400 bytes, a reduction of 83.96% against that full-image coverage. The enclosing rectangles covered 40,217,600 byte equivalents, 72.73% below full-frame coverage. Twenty-seven presentations required no refresh. The other 33 each requested one rectangle. These are direct observations of the selected policy compared to a geometric full-image reference for the same events.

The previous renderer cleared and painted directly into the destination. The full-image reference expresses the area of those images. It does not claim a measured count of physical stores by the old renderer. Skia can overwrite a pixel more than once while drawing. The current helper's logical copies can also translate into a different number of physical memory transactions. The scope of the percentage is the amount of visible framebuffer data explicitly copied by the helper compared with publishing one full image per event.

The five forced first images contribute 12,288,000 bytes to the copied total. Removing those five from both the numerator and denominator leaves 55 presentations and 11,366,400 copied bytes against 135,168,000 full-image bytes. That is a reduction of 91.59%. The distinction is useful when comparing startup-heavy traces with longer running sessions. The second number still includes early state updates. It should not be treated as a steady-state estimate.

### A sixth client deployed inside the running guest

The developer console launched a JavaScript project named `dev_counter`. The worker and its associated `dev_counter_ui` became the fourteenth and fifteenth children. The window entered the same native presentation path. This additional client verifies that the change applies to an application started through the runtime mechanism as well as the original packages. No renderer-specific changes were made to the counter application.

![Monitor lists fifteen children beside the newly launched counter](_assets/genode-041-run.png)

*Figure 3. The left application shows the Fleet inspection table. The new right-hand client displays its initial count and Increment action. The visible memory total comes from this particular Monitor refresh. The later operator snapshot used in the RAM comparison contains slightly different values.*

The counter produced twelve frames, seven unchanged. It contributed 3,404,800 copied bytes and 7,126,400 byte equivalents of refresh coverage. The combined six-client trace contains 72 presentations, 34 unchanged, 27,059,200 copied bytes and 47,344,000 byte equivalents in submitted rectangles. Full-image coverage was 176,947,200 bytes. The corresponding reductions are 84.71% for copies and 73.24% for requested area. The clients issued 38 refreshes in this trace.

The samples do not cover identical user actions. Monitor refreshed its inspection table while some other applications received focus or input without visible changes. The sums answer how much the identified sequence published. Ranking applications by their row totals would confound content, event frequency and the order in which the operator exercised them.

### Elapsed time and the case of a slow unchanged frame

The table below uses the entire six-client sample. The first frames, unchanged frames and changed frames after the first partition the trace. The median is the middle value after sorting, or the arithmetic mean of the two middle values for an even group. The intervals are expressed in microseconds. Ranges capture the recorded minimum and maximum without dropping slow observations.

| Presentations | Count | Median raster | Raster range | Median publication | Publication range |
| --- | ---: | ---: | ---: | ---: | ---: |
| First | 6 | 31,864.5 | 23,523–73,712 | 5,263.5 | 1,047–6,173 |
| Changed after the first | 32 | 4,971 | 2,549–123,246 | 1,050 | 584–16,336 |
| Unchanged | 34 | 2,219 | 1,690–13,098 | 978.5 | 732–24,366 |
| All | 72 | 3,678.5 | 1,690–123,246 | 1,071 | 584–24,366 |

The most expensive publication interval in the sample belonged to an unchanged Tasks frame. Its serial record is useful because it rules out two tempting explanations.

```text
[init -> runtime -> fleet -> tasks_ui] PRESENT frame=11 rows=0 first=0 past=0 raster_us=4498 publish_us=24366
```

That publication copied no rows and issued no GUI refresh. A claim that all of its 24,366 microseconds were spent in the GUI refresh would conflict with the measured path. A claim that the full cost arose from comparing rows would also require more evidence. The timer measures elapsed time across comparison and scheduling effects. Distinguishing those contributions would require a thread execution trace or paired CPU-time and elapsed-time observations at the same boundary.

The six clients accumulated 854,147 microseconds in the raster intervals and 223,072 in the publication intervals. They ran independently. The sum of concurrent intervals is not the elapsed time needed to start a desktop. The measurements support a concrete next experiment. Trace the scheduling of the window entrypoint alongside the interval markers and determine how much of a long unchanged publication was spent actually running the comparison.

## 11. What happened to memory

At the first sampled frame each of the six clients reported fifteen 512 KiB backing objects and five occupied superpages. Each used 7.5 MiB of backing in this pool. For the same occupied superpages the old policy would have required 10 MiB. The resulting 2.5 MiB saving per client exceeds the 2.34375 MiB image payload by 0.15625 MiB, or 160 KiB. The backing required ten more capabilities than one object per occupied superpage in that comparison.

At frame twelve, Notebook reported sixteen chunks and six occupied superpages. The other clients still reported fifteen chunks and five occupied superpages. The Notebook snapshot therefore represented 8 MiB of backing against 12 MiB under the whole-superpage calculation. The measurement proves a different occupancy at that sample. It cannot determine which individual JavaScript allocation, cache entry or other object first required another page.

| Set of observations | Actual backing in MiB | Whole-policy model in MiB | Difference in MiB | Private images in MiB |
| --- | ---: | ---: | ---: | ---: |
| Original five at frame 1 | 37.5 | 50 | 12.5 | 11.71875 |
| Original five at frame 12 | 38 | 52 | 14 | 11.71875 |
| All six at frame 1 | 45 | 60 | 15 | 14.0625 |
| All six at frame 12 | 45.5 | 62 | 16.5 | 14.0625 |

The rows combine local presentation numbers across processes. They are not simultaneous system snapshots. They allow a calculation of the storage policy at comparable points in each process's presentation sequence. They do not include the table of capability entries, the cost of attaching the images, session bookkeeping or any other memory outside the pool and the private image payloads.

### The complete child report gives a different answer

The operator's `inspect` response contained an init report for fifteen children. This report records each child's actual used RAM and used capabilities at a particular inspection. The five names from the earlier deployment all appear once. The table uses those names for the comparison. Each value comes from the raw records in the ticket. Rounding occurs only for display.

| Client | Earlier MiB | Current MiB | Change in MiB | Earlier caps | Current caps |
| --- | ---: | ---: | ---: | ---: | ---: |
| Tasks | 141.06 | 139.93 | −1.13 | 140 | 148 |
| Files | 140.75 | 140.41 | −0.34 | 138 | 150 |
| Monitor | 148.00 | 151.65 | +3.66 | 159 | 172 |
| Notebook | 141.39 | 140.49 | −0.90 | 142 | 149 |
| Console | 141.01 | 145.32 | +4.31 | 140 | 156 |
| Five common windows | 712.21 | 717.81 | +5.60 | 719 | 775 |

The earlier five-client sum was 712.2109375 MiB. The current sum was 717.80859375 MiB. The difference is an increase of 5.59765625 MiB and 56 capabilities. The additional counter used 140.65234375 MiB and 150 capabilities. All six graphical clients together used 858.4609375 MiB and 925 capabilities. The complete set of fifteen children used 1,150.26953125 MiB and 1,634 capabilities. These final totals exclude the other system components outside the observed init.

The increased five-client total is the strongest reason to keep the backing measurement separate from the overall memory claim. The pool counters measure one class of objects for a known occupancy. Most of the roughly 140 MiB charged to a client lies outside that class. The earlier applications also used different package revisions. The new Console includes development functions. Monitor processes more children and receives more observations. The operator obtained the current sample after additional application activity. The table cannot attribute any particular share of the increase to those differences without a controlled comparison.

Even within the same boot, Figure 3 shows 1,146.9 MiB and 1,638 caps while the operator's report gives about 1,150.27 MiB and 1,634 caps. The screenshots and report are separate samples. Holding the same application count fixed does not hold the clients' allocation state fixed. A reliable study of much smaller changes should collect repeated samples at defined transitions with identical application packages and inputs.

The implementation achieved the backing reduction for the measured occupancy and reduced writes to the GUI framebuffer. It did not demonstrate a net reduction in reported client memory. Further work on memory should first attribute the larger allocations outside this regular pool. An experiment that focuses exclusively on the remaining 7.5 MiB cannot explain the other approximately 130 MiB charged to a typical client. Mapping those objects to their owners is a better basis for deciding whether a larger change in renderer ownership is justified.

## 12. Reproducing the measurements

The shortest way to review the results is to reprocess the recorded evidence. The measurements are plain text. The ticket's Node script imports the existing Monitor parser so it must run from the Genode source checkout. The example below assumes that the ticket repository is in the path used by the experiment and that Node can import the TypeScript module directly. The latter operation was exercised in the project with Node 24.18.0. The host C++ tests need a working g++ with C++20 support.

```bash
day=/home/manuel/code/wesen/2026-12-15--genode-falkon-sel4/ttmp/2026/12/18
ticket="$day/GENODE-041--renderer-sharing-and-selective-presentation"
baseline="$day/GENODE-035--a-working-javascript-desktop-on-sculpt"

bash "$ticket/scripts/check.sh"
node "$ticket/scripts/measure.mjs" \
    "$baseline/sources/boot-initial.txt" \
    "$ticket/sources/current.txt" \
    "$ticket/sources/presentation.txt" |
    diff -u "$ticket/sources/measured.txt" -
```

The host timing values will move between runs. The assertion cases and logical copy volumes should stay fixed. The recorded serial analysis is deterministic. An empty diff confirms agreement with the archived totals, medians and extrema. The analysis rejects missing presentation numbers, duplicate starts, incomplete samples, out-of-range damage and inconsistent allocation products. When measuring a subsequent reboot, select one complete lifetime per window. Concatenating logs from multiple launches with the same application names would mix process identities.

For a new live measurement, rebuild the native window using GENODE-023's `scripts/01-window.sh` and verify that the package contains the new binary. Use the integrated GENODE-036 staging and boot procedure with a fresh image destination and an independent writable guest overlay. Retain the serial stream from the start. Install the application set, launch all five original graphical clients, start the additional developer project and exercise input in each client until frame twelve has been logged. Capture the operator's inspection report and store its `report` text. For each measured window retain the `PRESENT` and `PA` records including the component prefix. The supplied `presentation.txt` illustrates the exact form.

The logging window is deliberately short. To study a particular interaction rather than startup, introduce a way to arm the existing measurement at a selected application transition. An action such as saving the same text in the same notebook under both policies gives a better comparison than increasing the number of unrelated early events. For a true latency study, observe when the corresponding output first reaches the host's visible screen and record host scheduling and I/O conditions.

### Limits of the experiment and further work

The present measurements establish correctness of the row helper for the exercised cases, successful execution by six real clients, representative accounting snapshots and logical output volume for the captured sequence. They include a negative result for the dense host test and an observed increase in the later five-client RAM sum. They leave several narrower questions open.

- **Attribute the remaining memory.** Classify dataspace allocations by owning component and purpose before proposing consolidation of independent renderers.
- **Control the RAM comparison.** Replay identical packages and inputs on the same guest settings with each policy, recording child usage at the same transitions.
- **Measure visible latency.** Correlate a specific input, its worker response, renderer execution, GUI refresh and a host-observed pixel change.
- **Evaluate disjoint damage.** Compare the existing single rectangle with a bounded set of regions on the measured sparse Monitor workload, including the price of any additional calls.
- **Investigate incremental raster.** Determine whether Blink can provide reliable damage before playing the complete record while preserving correct invalidation on state changes.
- **Evaluate a shared renderer separately.** Define document ownership, authority, callback routing and failure behavior before comparing process consolidation with the isolated clients measured here.

## Source and measurement references

The analysis uses project sources and captured observations. The native change is pinned below. Deployment and application code evolved independently during the integrated run. The ticket retains the exact numeric inputs and the procedure needed to repeat the calculations. All relative source paths below are rooted at the Genode checkout or at the named ticket.

- [Native implementation at 6aece81](https://github.com/wesen/genode-sculpt/commit/6aece81f048bcbe87d4949807b61ec478bbfb4d4) covers the pool implementation, target-specific compiler flag, window lifecycle and row helper.
- [Original window before the change](https://github.com/wesen/genode-sculpt/blob/cf19161535c8e59940108cea490ea4af3f6366a1/repos/gems/experiments/blink/src/app/blink_window/main.cc) shows direct rendering and full refresh.
- [Local document renderer](https://github.com/wesen/genode-sculpt/blob/6aece81f048bcbe87d4949807b61ec478bbfb4d4/repos/gems/experiments/blink/renderer/document.cc) contains the active application, trusted binding, startup, scheduler and Skia raster implementation. Its adjacent `document.h` specifies the native interface.
- [Report channel implementation](https://github.com/wesen/genode-sculpt/blob/6aece81f048bcbe87d4949807b61ec478bbfb4d4/repos/gems/experiments/services/include/channel.h) supplies the shared request buffer, response handler and watch operation.
- [Genode Bit_array](https://github.com/wesen/genode-sculpt/blob/6aece81f048bcbe87d4949807b61ec478bbfb4d4/repos/base/include/util/bit_array.h) defines the range occupancy test. [Attached RAM dataspace](https://github.com/wesen/genode-sculpt/blob/6aece81f048bcbe87d4949807b61ec478bbfb4d4/repos/base/include/base/attached_ram_dataspace.h) owns the private allocation and mapping.
- [Nitpicker source](https://github.com/wesen/genode-sculpt/tree/6aece81f048bcbe87d4949807b61ec478bbfb4d4/repos/os/src/server/nitpicker) provides `framebuffer_session.h`, `gui_session.cc`, `main.cc` and `view_stack.h`. These files define dataspace acquisition, texture replacement and the handling of refresh rectangles.
- [Studio sources](https://github.com/wesen/genode-sculpt/tree/sculpt-source/repos/gems/experiments/workspace/studio) contain `fleet/policy.js`, `fleet/stage.py` and `apps/monitor/{service.ts,view.tsx,report.ts}`. They define package routes, resource budgeting and the displayed inspection data.
- GENODE-014, `scripts/damage.h`, is the original row-comparison experiment. GENODE-015, `sources/06-pixels/diary.txt`, records the browser replay and the earlier dataspace replacement finding.
- GENODE-023, `scripts/01-window.sh`, is the relink command. GENODE-035, `sources/boot-initial.txt` and `sources/evidence.txt`, contains the prior init record and deployment details. GENODE-036, `scripts/02-boot.sh` and `scripts/03-build.sh`, supplies the integrated build and guest procedure.
- [GENODE-041 ticket](https://github.com/wesen/2026-12-15--genode-falkon-sel4/tree/main/ttmp/2026/12/18/GENODE-041--renderer-sharing-and-selective-presentation) contains the intern guide, implementation diary, C++ host tests and `scripts/measure.mjs`. The measured inputs are `sources/current.txt` and `sources/presentation.txt`. The recorded results are `sources/measured.txt`, `sources/host.txt` and `sources/build.txt`. The three original guest screenshots are in the same directory.
