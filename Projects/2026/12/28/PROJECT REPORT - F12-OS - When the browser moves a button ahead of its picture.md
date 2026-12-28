---
title: "F12-OS - When the browser moves a button ahead of its picture"
aliases: [F12-FRAME-OWNERSHIP]
tags: [project, glimmung, graphics, scheduling, measurement]
type: project
status: complete
created: 2026-12-28
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When the browser moves a button ahead of its picture

On the Framework 12, open Noise in Paper, enable the GPU and start Sleep.
A creature crosses the room. Its name follows it. Try to drag the creature.
The browser decides which button receives the press even though another
program drew the body. The two programs need a common answer to a simple
question. Which position has actually been used to build a picture?

In an earlier run of Glimmung, six seconds of playback gave 264 visible
Room replies and 631 desktop exchanges. At 60 refreshes per second the
panel had time for about 360 refreshes. To understand how both counts
can be true, we have to trace the pictures separately.

## The image sources

The source paths below are relative to book/kern/devloop in F12-OS.
Begin with `js/services/desk/ui/noise.js`. The function `draw` runs when
the browser invokes an animation callback. It advances the simulation
and computes the projected position and size of each creature. A
projection converts coordinates in the simulated room into coordinates
in the browser window.

Two consumers use those coordinates. The geometry builder produces
vertices for the room and the creatures. The function `crowd` positions
HTML buttons. Each button includes an accessible name, receives pointer
events and contains a visible label. The projected position is also
stored in the creature's runtime state. Dragging uses the stored value.
Moving just the button would leave the drag calculation using a different
position.

A surface is a numbered source of pixels. Each surface can have several
buffers, so a program can prepare pixels while another buffer remains
available for display. A desktop layer identifies the source and the
rectangle in which to show its pixels. In the Paper layout, the opaque
Room surface covers the browser's canvas. Rectangles above that surface
bring the browser's labels and controls back into view.

```text
                  projected positions
        +------------------+------------------+
        v                                     v
    mesh sections                       HTML buttons
    tuner.js paint                      crowd and Blink
    /browser/room                       browser canvas
    draw service                              |
    GPU surface                               |
        +----- clipped layers from programs.js+
                           |
                     panel buffer
```

The event named `program-windows` asks the parent page to inspect those
rectangles. In `programs.js`, the function `change` combines notifications
until the next animation callback. The function `look` reads the iframe
position and scale, projects the labels into desktop coordinates and
clips the result. Only a changed serialized list requires a new POST to
`/browser/windows`. Even when the list compares equal the browser has
already read the layout.

## How one picture can cause more than one exchange

Read `kernel/console.c` together with `kernel/surface.c`. In
`con_show`, the desktop brings new browser pixels and consumes pending
window placement through `surface_take(1)`. Committing placement here
keeps the list of rectangles together with the browser picture that
contains their contents. Independently, `surface_turn` can call
`con_join` to incorporate ready window pixels with the existing
placement.

Both paths reach `exchange`. It prepares a display buffer, submits a
flip and, when the desktop has layers, calls `surface_told`. That last
operation contributes to the join counter. A single exchange can serve
more than one source. Several submissions can concern the same physical
refresh. Establishing which pixels the display controller read would
require a separate observation.

This explains why subtracting 264 from 631 cannot count discarded meshes.
The desktop counter covers other activity as well. The Room counter
counts successful replies with the surface marked visible. The counters
also have different boundaries. Reading `windows.costs()` resets its
totals, while the Room's `seen` count accumulates. The host reads the
kernel before the first browser mark and after the last one. Use the
difference between browser marks for the Room rate.

## Testing a browser hint

A CSS declaration on the buttons, `will-change: transform`, tells the
browser to expect movement. Keeping resources for moving elements can
make transformations cheaper. On this machine Blink still supplies a
software picture to the desktop. We need to measure both the cost of
maintaining resources and the cost of producing the pixels.

I changed the hint to `auto` on all three live buttons, read the
computed styles, then removed the inline property. The same iframe ran
the initial control, treatment and second control. The saved scene
continues moving. These runs therefore test live behavior with varying
geometry. An early attempt to reload the iframe between samples lost
the scene. The collector now waits for all three controls and checks
surface identity.

| Generation 42 Sleep interval | Visible replies | Active CPU0 ms per reply | Joins | Package mJ per reply |
|---|---:|---:|---:|---:|
| Original hint | 288 | 19.66 | 660 | 396.2 |
| Automatic | 283 | 18.44 | 648 | 373.4 |
| Original restored | 301 | 17.54 | 685 | 362.7 |

Active CPU0 time here means the accounting interval less its rest
category. Divide nanoseconds by one million and then by the visible
reply count. This includes browser, driver, desktop and other work on
CPU0. Package energy covers other processors as well. The intervals
span slightly more time than the browser marks do.

With only the first two rows we could have reported 1.22 ms less active CPU0 time and 22.8 mJ less package energy per reply.
Restoring the original setting gave an even lower cost. The treatment
lies inside the control range on both measures. Control CPU time drifted by 11% and energy by roughly 8%. Scene motion and run order could explain either change. This test cannot exclude a smaller effect. The stylesheet stayed
unchanged.

## Keeping the position with the geometry

The more useful observation came from the queue in
`js/services/desk/ui/tuner.js`. A request can be waiting for a reply
while one more mesh is prepared. The reply establishes which sections
the next request can reuse. If the prepared mesh is already waiting,
the producer must leave its storage alone. Previously the callback still
computed a new set of projections, moved the buttons and asked the
desktop to measure them. No mesh would contain that set of coordinates.

Commit bd9c851 keeps the button and the stored hit position together.
The following pseudocode omits view changes and error handling.

```text
advance simulation and voice clocks
if GPU Room has a queued mesh or a closing request still in flight:
    schedule another callback
else:
    project and sort creatures
    build the picture for this pose
    place the buttons for this pose
    request placement when a Room surface is present
update the timing plots and playback controls
```

An edit calls `kick`, which invalidates the queued pose. The next
callback can replace it. Ordinary ticks leave the pending work intact.
The Canvas branch, which paints the scene in the browser, continues building every requested picture. The timing
plots showing each voice’s volume over time share the scale already computed for this callback. Repeated writes
of unchanged visibility flags for the GPU toggle and Hush (stop playback) are skipped.

On generation 44, the browser returned the following measurements for
surface 770. The interval was 6,018.6 ms long.

| Observation | Count |
|---|---:|
| Browser animation callbacks | 349 |
| Parent placement events | 288 |
| Accepted submissions recorded by the hook | 283 |
| Visible replies, 1049 minus 766 | 283 |

The three buttons retained names, positive widths and transforms. The hook checked those DOM properties. It did not exercise a physical drag while the queue was full. There
were 61 fewer events than callbacks. Other sources can emit the same
event, so the difference cannot count full queues exactly. A queued
pose can still be ahead of the display. The change removes the specific
case of deliberately positioning controls for a skipped pose.

## Where the RAM goes

The same ownership question arises in Tasks. The kernel row is a
difference. In `kernel/mm.c`, the allocator initializes `pmm_total`
from its initial free page count. In `kernel/load.c`, `load_json` reports
that pool, current free pages and the program account. The Tasks service
converts pages to KiB and its page subtracts the latter two counts.

```text
generation 43, GPU Room off
4,110,932 initial pages
− 3,902,981 free pages
−   191,950 program pages
=    16,001 pages × 4096 bytes = 62.504 MiB
```

In `kernel/surface.c`, a surface takes pages from the allocator and
lends them to the client. In `kernel/proc.c`, `proc_lend_at` charges
the program for additional page tables used to map the borrowed memory.
The backing pixels remain in the difference. The kernel executable's
section sizes are a separate measurement.

With Room acceleration off, surface 257 still belonged to draw. It held
two 1920 by 1200 XRGB pictures. Four bytes per pixel give 17.58 MiB of
pixel data. Its shown count was zero. Enabling acceleration brought in
a separate pair of 874 by 982 pictures and raised the kernel row to
79.734 MiB. Turning it off returned the row to 62.504 MiB. The observed
17.23 MiB increase covers the whole change in allocations. The smaller
pair's raw pixels account for only about 6.55 MiB. Pitch, tiling and
other graphics allocations require separate evidence before assigning
the balance. The existing full-screen pair was present in all three
samples.

## Reading the integrated result

Generation 44 includes userspace selection, deferred GPU checks and a
scheduler change. With only browser helpers eligible for two large
secondary processors, Sleep reached 46.17 visible replies per second.
Moving the leader as well gave 38.60. CPU0 browser execution fell from
10.04 to 0.91 ms per visible reply, while leader time across processors
rose from 10.11 to 13.32 ms. Reducing work on one processor can increase
the time required to finish a picture.

With secondary placement off we measured 41.16 replies per second in
this generation. All three intervals reported zero missed audio frames.
The earlier worker controls and the changing scene prevent attributing
a net FPS gain to the browser edit. The next measurement should classify
which mappings the browser repeatedly touches. A page fault can resolve
an existing mapping and need not increase resident memory.

## Reproducing the observations

Use the F12-FRAME-OWNERSHIP ticket under `ttmp/2026/12/28`.
Run its scripts from the repository root against the local desktop.

- `scripts/01-live.py HOST open off` loads the saved Room and measures
  silence and Sleep. Use `threads` or `all` on the open scene for the
  placement comparison. The setting persists until changed or rebooted.
- `scripts/02-cost.py` reads the raw logs. The first three cost columns
  following the lead PID are active CPU0, browser user execution on CPU0
  and desktop exchange, all in milliseconds per visible reply.
- `scripts/03-memory.py HOST` records the page and surface lists around
  the GPU toggle. `scripts/04-events.py HOST` counts parent notifications.
  Both expect the GPU control off initially.
- The raw files start with `notes/hw-runs/2026-12-28-frame-ownership-`.
  Use first, hint and last for CSS, memory and events for the focused
  tests, and final, workers and whole for generation 44. The older
  631-join sample is in `2026-12-28-cpu-owner-on.txt`.

See also [[F12-CPU-OWNER]], [[F12-USER-COMPOSITOR]], [[F12-ASYNC-GPU]]
and [[F12-MULTICORE-SCHED]].
