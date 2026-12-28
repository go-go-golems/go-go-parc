---
title: "F12-OS - Borrowing the browser request and reusing a drawing message"
aliases: [F12-VM-REUSE]
tags: [project, glimmung, memory, browser, graphics]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Borrowing the browser request and reusing a drawing message

During six seconds of Sleep, the desktop browser sent 175,772,336 bytes
of triangle data to the drawing service on the Framework Laptop 12.
After a change to the browser, a second interval sent 198,316,888 bytes.
The main browser thread needed about 64,000 fewer page touches despite
the extra drawing work. The time between visible pictures changed by
only a quarter of a millisecond. How can these results coexist?

A page touch here is the kernel's count of successful requests to
resolve memory for a thread. This can include finding a page already
present. A page charge means that the kernel supplied physical memory.
In [[F12-VM-PROFILE]] we measured both and found that a single repeated
byte copy instruction produced the great majority of new page charges.
The next question was which copies the application actually needed.

## Following one triangle buffer

Glimmung is our operating system. Its local browser hosts the desktop
and its apps, including Noise. The drawing service runs separately.
Dial is a browser object that tracks the surface and its outstanding
request. Its Frame method prepares submissions.
In the Paper interface, the animated Room builds triangles that describe
the shapes of three creatures. The collection of vertices and other
drawing data is called a mesh. The browser passes the mesh through a
local POST request. This request stays inside the desktop.

```text
Noise constructs the mesh
    │
    v
Chromium builds request body elements
    │
    v
Exchange joins the elements into one byte string
    │    local POST /browser/room
    v
glimmung.cc borrows bytes (formerly copied the mesh)
    │
    v
Dial::Frame fills retained storage (formerly a fresh message)
    │    kernel copies the message
    v
Drawing service validates and submits work for presentation
    │
    v
Reply tells the browser which slot it may use again
```

The surface is a picture of a particular size. Each slot identifies
one buffer for that surface. The browser can submit a new picture into
a free slot while a previous picture is still on display. It needs a
reply before assuming that a slot is free.

The original desktop code copied the request bytes into a separate
string before calling Frame. Frame then built another string containing
two surface arguments, a zero byte and the mesh. For a mesh of M bytes
this involved two logical copies of M bytes after the browser had
already assembled the body. Reallocation of a growing string could
increase the physical traffic further.

## Which bytes may we borrow?

The answer depends on who reads the bytes and when. In
user/browser/blink/door.cc the exchange owns the string containing
the body. Its call into the desktop passes a pointer to the characters
and their exact length. That call runs synchronously through the part
of Frame which consumes the mesh. A C++ string_view can represent this
range without taking ownership of its bytes.

The view cannot be stored for a later callback. Its owner can destroy
the body as soon as the desktop call returns. The new code uses the
view only while constructing an outgoing message. The separate browser
for Internet pages retains its existing permissions.

The outgoing message has a different lifetime. The operating system
copies a message into kernel-managed memory during UCALL_SEND. When
that call returns, the sender can change its own storage. The service
will still have its copy. In particular, the browser must distinguish
storage for the request from ownership of the picture on the display.

| Resource | Browser action | When permitted |
| --- | --- | --- |
| Incoming body | Read through a view | During the synchronous desktop call |
| Outgoing message | Overwrite its bytes | After the kernel has copied them |
| Picture slot | Draw into it again | When the presentation protocol releases it |

In practice Dial also rejects a second request while the first awaits
a reply. Closing with a pending request defers retirement. These checks
are still necessary even when no incoming request bytes survive the
call.

## Reusing a string without sending stale bytes

The outgoing string belongs to the Dial object for the surface. The
existing interface accepts one contiguous argument, so a single retained
string avoids changing the service protocol. In user/browser/dial.h the
essential operations are these.

```cpp
room_.clear();
room_.reserve(pair.size() + 1 + mesh.size());
room_.append(pair);
room_.push_back('\0');
room_.append(mesh);
Submit("draw", "room", room_);
```

Suppose the surface number is 257 and the slot number is 0. The text
`[257,0]` occupies seven bytes. The zero byte separating the arguments
from the mesh makes eight. A 28-byte mesh therefore produces a 36-byte
message. A zero inside the mesh is ordinary binary data. Computing its
length by scanning for a zero would truncate the request.

The distinction between size and capacity matters when a small picture
follows a large one. Size tells the kernel how much to copy. Capacity
tells the library how much storage it can use before acquiring more.
The host test sent a 3,145,736-byte message with a 3 MiB payload, then a 36-byte
message with a 28-byte payload. On the tested
library both messages used the same storage address with capacity
3,145,736 bytes. The second message matched the expected 36 bytes.
The test compares every byte and checks rejection of invalid lengths,
a pending close and a failed send.

That capacity has a cost. A surface can keep storage sized for a
previously large message even after many smaller submissions. The
existing checks require the mesh, when supplied, to contain at least 28 bytes,
at most 3 MiB and only whole four-byte words. They bound the logical message size.
Library allocation policy determines capacity. The close path releases
the retained string by swapping it with an empty one. We did not
measure a process resident memory reduction.

## Comparing different amounts of drawing

We tested the old and new desktop images with the browser kept on
CPU0. Each test included a silent interval and a Sleep playback interval.
The application counts visible replies when it receives confirmation
that a picture was shown. The drawing service counts requests and
the number of mesh bytes it received. These counters come from
different programs and are sampled at slightly different times.
A request near a boundary can have its reply outside that interval.

| Sleep, profiler disabled | Old image | New image |
| --- | ---: | ---: |
| Visible replies | 282 | 285 |
| Drawing requests | 286 | 290 |
| Mesh bytes | 175,772,336 | 198,316,888 |
| Main thread touches | 246,159 | 182,319 |
| Touches per visible reply | 872.90 | 639.72 |
| Touches per MiB | 1,468.47 | 963.99 |
| Milliseconds per reply | 21.376 | 21.119 |
| Mean package watts | 16.630 | 16.547 |
| Missed audio count increase | 0 | 0 |

For the old image, divide 246,159 by the number of MiB sent, or
175,772,336 divided by 1,048,576. That gives 1,468.47 touches per MiB.
The new value is 34.4 percent lower. The same calculation for silent
animation gives 1,473.48 and 981.89. The old silent interval recorded
129,998 touches for 92,510,636 bytes. The new one recorded 115,413
for 123,251,428 bytes. This normalization assumes a
connection between page demand and drawing volume. It includes
unrelated work by the main thread, so the ratio is an estimate.

An independent pair of instrumented intervals measured charges for
all browser threads. During Sleep the old image supplied 205,218
pages for 135,786,476 bytes and 219 replies, or 937 pages per reply and 1,585 pages per MiB.
The new image supplied 173,993 pages for 170,518,868 bytes and 240 replies, or 725 pages per
reply and 1,070 pages per MiB. The reduction of 515 pages per MiB is
close to the 512 ordinary pages occupied by two MiB. Borrowing one
input and reusing one destination can explain that scale of change.
The counts alone cannot identify how many bytes each allocation copied.

## What improved and what remains

The 0.257 ms difference per reply and 0.083 W difference in package
power both fall below the project's decision thresholds of 1 ms
and 0.1 W. These were short, changing scenes. We can support a
reduction in memory demand. A claim of smoother playback or longer
battery life would need stronger evidence.

The instrumented new image still had 41,579 charges with a candidate
caller in the standard string mutation function. Chromium request
body append had another 41,579. These are disjoint rows with return
addresses 0x43bc1f and 0x1cc92e0 respectively. Together they account
for 83,158 of the 173,993 charges. The desktop still joins the request
elements into a string before we see them. An experiment in
blink/door.cc could borrow the bytes of a single element for the
synchronous call. It would require a browser engine build and checking
how multiple elements and cancellation interact with the lifetime of
the request. The shared string function alone cannot prove that
this particular change would remove another copy.

## Reproduction

The implementation is commit f4d510d under book/kern/devloop. Inspect
user/browser/glimmung.cc, user/browser/dial.h, kernel/ucall.c and the
host fixture host/dialtest.cc. The old F12 image had CRC 506721223 and copy instruction
0x646c7c7. The new one had CRC 157812084 and instruction 0x646c8c7. The new image's symbols are in F12-VM-REUSE sources/new-symbols.txt.

From the repository root in Bash, compare the archived intervals.

```sh
python3 ttmp/2026/12/28/F12-VM-REUSE--*/scripts/02-compare.py \
  notes/hw-runs/2026-12-28-vm-{profile-leaf2,reuse-before,reuse-off,reuse-control}.txt
```

The before and control files are unprofiled. The suffix off in the
new profile means multicore placement was off. Reuse was enabled. The comparison prints
file, mode, replies, requests, bytes, replies per second, main thread
touches, touches per reply, touches per MiB and charges per MiB when
available. The ticket's sources/frame.txt preserves the separate
audio, power and drawing measurements.
