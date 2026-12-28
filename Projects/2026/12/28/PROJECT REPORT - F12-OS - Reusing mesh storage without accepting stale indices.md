---
title: "F12-OS - Reusing mesh storage without accepting stale indices"
aliases: [F12-DRAW-MEMORY]
tags: [project, glimmung, rendering, memory, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Reusing mesh storage without accepting stale indices

Move the last vertex of a triangle by one pixel. In the Room renderer on Glimmung, four bytes describe its new position. Suppose the browser sends exactly those four bytes and identifies the two unchanged vertices. How much storage must the drawing service allocate for the new positions?

Our old decoder allocated twelve bytes for that stream. The new one can reuse the earlier buffer. Across 270 figure frames this change reduced cumulative backing storage allocations by 76.4%. To understand what the number means, we need to follow the data through the browser, the service and the graphics engine.

## The observation that prompted the investigation

During a playback test on the Framework Laptop 12 the drawing service restarted. The animation lost its destination surface, the image into which it was drawing. The service recorded an out-of-memory exception at dispatch in `book/kern/devloop/js/bench.js`. The trace ends in an assertion failure because the experiment required one live surface throughout.

The function dispatch receives messages for all operations in the service. It can fail after earlier operations consumed memory. Its stack alone cannot identify the cause. We therefore separated two questions.

- Does the process retain more memory after each interval of playback?
- Can we eliminate repeated allocations while preserving all the bytes that reach the drawing operation?

The first question needs measurements on the actual interpreter. The second can be tested with identical inputs under two versions of the decoder.

## Follow one position through the service

The browser runs Noise, an application in which animated creatures respond to sound. Its Room view uses the local browser's drawing permission. The code in `book/kern/devloop/js/services/desk/ui/room-mesh.js` constructs a packet of ordered sections. Each section describes vertices and the order in which to use them. Every three indices select a triangle.

Two signed sixteen-bit coordinates give one position. A separate four-byte word gives its color. A three-vertex triangle uses twelve bytes of positions, twelve bytes of colors and three 16-bit indices occupying six bytes plus two bytes of padding. These 32 bytes describe the streams. The packet also contains headers.

For an update the browser can name a previous frame by its serial and report that the first two positions are unchanged. The drawing service matches the serial and surface before consulting the earlier frame. It now needs to combine eight existing position bytes with four new ones.

```text
old logical positions       A A A A B B B B C C C C
incoming suffix                             D D D D
new logical positions       A A A A B B B B D D D D
underlying storage          A A A A B B B B D D D D . . . .
```

The dots mark spare capacity. A typed array view limits the bytes available to its consumer. With a twelve-byte view the uploader cannot treat the extra four bytes as another position. When a fourth vertex appears, a sixteen-byte view can use that space.

In `book/kern/devloop/js/services/draw/service.js`, follow the room operation through `request`, `roomPacket` and `paintRoom`. The first serializes drawing work. The second reconstructs CPU streams. The third transfers the required ranges into graphics memory and waits for the batch to finish. When the engine goes idle, `sleeps` releases that graphics memory. The service retains CPU streams so a later update can reconstruct the picture even if it omits a prefix.

## Choose a capacity rule

Allocating exactly the requested length wastes little space on any one frame. It also requires a replacement whenever length changes. Reserving two full copies of the 3 MiB expanded packet limit would occupy 6 MiB even for one triangle.

We use the smallest power of two greater than or equal to each positive stream length. The new view has exactly the length from the packet. If the previous buffer has the chosen capacity, the service can reuse it. Otherwise it allocates a replacement and copies any retained prefix. A stream of length L then has capacity at least L and strictly less than twice L. A shrink across a size boundary releases the larger buffer when the previous references disappear.

Consider a mesh with six indices and the following vertex counts. Begin with no retained storage. Each row shows the additional position capacity allocated during that transition.

| Vertices | Position length | Capacity | New bytes |
|---|---:|---:|---:|
| 3 | 12 | 16 | 16 |
| 4 | 16 | 16 | 0 |
| 5 | 20 | 32 | 32 |
| 4 | 16 | 16 | 16 |
| 3, 3, 4, 4, 3 | 12 or 16 | 16 | 0 |

Positions consume 64 new bytes over the sequence. Colors consume another 64. The six indices occupy twelve bytes, already aligned to four bytes. Their backing buffer requires sixteen bytes once. The four spare bytes are outside the view and are never part of the packet. Total new backing storage across nine frames is 144 bytes. The original decoder allocated 372 bytes for the same fully changing streams. Repeatedly alternating between four and five vertices would make the capacity rule less effective.

## Preserve index validation across a change in ownership

Suppose the first section is correct and the last is truncated. If the decoder overwrites a position in the first section immediately, the next valid packet may refer to the old serial and inherit a position from the rejected update. The decoder must keep the earlier bytes unchanged while checking the packet.

It records each pending write as a destination view, an offset and a view of the incoming suffix. New storage can receive a copy of an existing prefix immediately because the old frame cannot see the new buffer. All writes to retained destinations wait until every section and the final packet length have passed validation.

There is a second issue. Previously the validator could inspect a complete index array after reconstruction. Now the final array may not exist yet. The retained prefix and incoming suffix have to be checked separately.

Consider the old indices 0, 1, 2 followed by a padding halfword containing 3. With three vertices the indices are valid. A later six-index list retains the first eight bytes. The fourth halfword is now an index. Its value 3 exceeds the largest valid index 2. A validator trusting every retained byte would accept the invalid reference. The implementation trusts at most the previous index count. If the vertex count shrinks it checks the entire active prefix again. The new suffix is checked through the last active index, excluding final padding.

Once the packet passes, the decoder retires the previous serial and applies the pending writes. The CPU data has now changed, but no request can yet name it as a base. Only the successful completion of the graphics batch publishes the new frame. A graphics failure leaves no earlier serial attached to partially replaced bytes. This design relies on the existing serialized drawing requests. A decoder running multiple batches concurrently would need to establish separate ownership for all buffers still being read.

## Measure the exact same inputs

The F12-DRAW-MEMORY ticket under `ttmp/2026/12/28/` contains `scripts/03-ownership.mjs`. It extracts the previous production decoder from commit 231038a and runs it alongside the changed decoder. The test compares decoded sections for each packet and counts each distinct backing buffer once. It also injects invalid indices, promoted padding, a missing section and a trailing word.

| Host experiment | Earlier allocation | New allocation |
|---|---:|---:|
| Nine frames with changing sizes | 372 bytes | 144 bytes |
| 270 figure frames | 11,727,764 bytes | 2,770,944 bytes |

Divide the difference of 8,956,820 by the original 11,727,764. The result is 76.37%. This counts only buffers for the three decoded streams. Packet storage, typed array objects, temporary descriptors and graphics allocations are outside the measurement. An independent fixture from F12-ROOM-RESIDENT also checked 876,185 vertices across 275 frames against expanded geometry.

## Check the interpreter on the laptop

The service runs QuickJS in an arena that starts at 8 MiB and can grow toward 64 MiB. In `book/kern/devloop/js/jsvm.c`, n_memory reads current allocation and the peak since the last query. It then runs collection and measures retained bytes. Asking this question changes the timing of collection.

The ticket's `scripts/01-live.py` opened the Room and selected Sleep, a sound setting. It sampled the active surface and heap four times at six-second intervals and silenced playback afterward.

| Measurement | Generation 48 | Generation 50 |
|---|---:|---:|
| Previous completed batches | 1,999 | 0 |
| Additional completed batches | 1,204 | 1,245 |
| Highest sampled active peak in bytes | 12,498,432 | 11,461,248 |
| Held at final collection in bytes | 4,866,976 | 4,787,760 |
| Additional service starts | 0 | 0 |
| Additional missed audio frames | 0 | 0 |

The generation 48 service had already processed 1,999 Room batches before the comparison. The new run started fresh and included other kernel changes. Pose sequences varied. These data confirm the new decoder operated on the laptop, but cannot assign the difference in peak heap usage to this patch.

Read `(await services.draw.status()).roomStorage` on the bench. The new run recorded 11,523,584 bytes of new backing capacity, 833,981,996 logical bytes on reused buffers and 917,504 bytes of capacity in the final published frame. A query during a batch can yield zero published capacity because the new serial is pending. Working data still exists at that instant. Adding allocated and reused would mix capacity with logical length.

## What remains unknown

Neither active run reproduced the generation 47 restart. A failed request for contiguous memory could occur even with substantial total free storage. The current measurements do not reveal the failed size or the largest available block at that moment. Those would be the useful next observations in `js/arena.c` if the failure returns.

For reproduction start at commit c21f754 and the tests in de1c06f. Compare `notes/hw-runs/2026-12-28-draw-memory-baseline.txt` and `notes/hw-runs/2026-12-28-draw-memory-after.txt` with the ticket's `scripts/02-summary.py`. The interrupted trace is `notes/hw-runs/2026-12-28-smp-after1.txt`. The original exception is recorded in F12-SMP-MEMORY diary step 3.
