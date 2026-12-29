---
title: When two views can read one published window
aliases: [Glimmung zero-copy thumbnails]
tags: [project, f12-os, graphics, compositor, measurement]
status: complete
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When two views can read one published window

In Glimmung's Classic desktop, a running program can appear twice in one scene. Open Pattern and Shaders side by side, play both, and choose **Scenes → Thumbnails** with Shaders as the base. Each picture from Shaders should appear in the large view and the small one together. The program may already be preparing its next picture when the graphics engine reaches the miniature.

The [earlier implementation](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/notes/diary/2026-12-29-282-live-thumbnails.md) copied each application picture into private browser memory. That let the program move on as soon as the copy finished. We wanted to let the graphics engine read the original picture directly. To remove the copy we had to replace the lifetime guarantee that came with it.

> [!summary]
> On a Framework Laptop 12, generation 88 reads published application pictures directly in eligible Classic thumbnails. The browser still uploads HTML. Direct reads reduced median preparation time but lowered the submission rate when used alone. With command reuse and asynchronous drawing, two runs reached 58.88 and 59.00 scenes per second at about 9.32 W of processor package power. The staged path reached 56.31 and 56.63 at about 10.65 W.

## What the graphics engine reads

[Scene 108](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/notes/hw-runs/2026-12-29-gpu-batch-trial.txt#L31) in our first experiment recorded these fields.

```text
imports [[771, 1013], [1026, 1010]]
direct  [2, 5917644, 2345328]
```

Surface 771 belonged to Shaders. Its revision 1013 supplied both views. Pattern contributed revision 1010 of surface 1026. A surface is an allocation of equal-sized picture slots. A revision records which submission became the current picture, called the front. The two images contained 5,917,644 bytes of pixel data, excluding row padding. This is the payload the browser avoided copying from the applications. It still wrote 2,345,328 bytes of its own page into GPU-readable storage, including controls and any padding from writing four pixels at a time. Neither count measures total memory traffic. The engine must also read its inputs and write the result.

The local browser arranges the views. Chromium Viz resolves their order and checks the geometry. Glimmung's Draw service constructs GPU commands. The kernel owns each allocation. A grant is permission to use it for a particular purpose, such as reading a published picture for the local desktop. The direct path accepts explicitly shared multi-slot windows with linear XRGB pixels and no embedded surfaces. The high byte of an XRGB pixel can be arbitrary. Opaque sampling uses only the colour channels. Translucency, effects, embedded surfaces and scenes that exceed the GPU mapping budget use the existing copied inputs.

## Which slot can be painted again?

Suppose a program has two slots. Slot 1 is the front and Draw is reading it. The program paints slot 0 and asks to show it. If the kernel makes 0 the new front immediately, neither slot can be offered for reuse. Returning an empty free list would leave the producer with no way to learn that slot 1 became free later.

In generation 88 the kernel [defers selection](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/kernel/surface.c#L384-L388) while Draw holds the current front. The publication of slot 0 stays pending. When the engine finishes, the kernel can select slot 0 and the ordinary reply can return slot 1. Other windows can keep advancing. This rule can delay one producer. We did not measure that delay in isolation.

The [two requests](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/kernel/surface.c#L1045-L1084) have different jobs. The browser's peek tells it what is available and subscribes to changes. It holds nothing while the browser works out the geometry. Draw asks for the actual mapping just before submission. Here is the sequence in pseudocode.

```text
browser    peek(window, output) → allocation, revision, slot, size
Draw       hold(window, output, revision, slot, allocation) → address, key
GPU        read that slot for every view in this submission
Draw       release(key) after completion
kernel     permit the next front change
```

The kernel checks the current local browser, output ownership, designated drawing service, source grant, subscription and exact selected picture. If the front has changed since the peek, Draw releases any other inputs it has already acquired. The browser restages the frame from fresh copies. This happened 23 times in 486 submissions under the default settings in our paired test. None of those 23 should count as a direct read.

Why send an allocation number as well? On resize the kernel [transfers the window number](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/kernel/surface.c#L1246-L1262) to new storage. A reader of the old storage must release the old pages. Its key belongs to that reservation and keeps working after a rename or close.

## The last reader

[The GPU mapping](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/kernel/graphics.c#L2644-L2717) covers only the selected slot. The kernel clears the write bit at the last page-table level. It flushes CPU-produced bytes before their first GPU read for the revision. The engine invalidates translations at the beginning of a request. The temporary mapping can coexist with a producer's independent write permission. Programs still have to obey the free-slot list in their own mappings.

A timeout in the browser cannot establish that an engine has finished. If the engine still has a list queued or active, [retirement](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/kernel/surface.c#L818-L840) keeps the slot reserved. The kernel retries after the driver has made progress. A producer exit cannot release those pages under a running engine. Output retirement is separate again. The display controller can still be reading the completed scene long after Draw has released its inputs.

## Why removing the copy saved almost no time at first

In [generation 87](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/notes/hw-runs/2026-12-29-gpu-batch-initial.txt#L7-L23) the first pair measured 9.566 ms with staging and 9.559 ms with direct inputs. The graphics engine alone went from 3.528 to 5.408 ms. We had stopped uploading HTML hidden by the application but still asked the GPU to draw that whole rectangle before covering it again.

The browser now [splits the HTML into borders](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/user/browser/scene.h#L185-L203) around the first opaque window. An eight-pixel tile shrunk to four samples the original at positions 1, 3, 5 and 7, measured from the left edge. If the application occupies the interval from 2 inclusive to 6 exclusive, it supplies the middle two pixels. A control over the interval from 4 to 6 restores pixel three from the browser. The application and the borders must use the same centre test. Scaling each clipped rectangle separately can shift an edge.

The first run also recorded zero command reuse. Shaders draws through the same service. Evicting its ordinary mapping on every read discarded the saved commands. [Draw now keeps the two grants separate](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/js/services/draw/service.js#L361-L420). The mapping that lets Shaders write pictures stays in place. Draw must still obtain a new one-slot mapping for the thumbnail every time. When the GPU address, layout and drawing operations match the previous submission for this output slot, Draw can run the same commands against the newly mapped pages. The browser and mapping changes shipped together, so comparing the two generations cannot isolate their individual effects.

## A shorter wait and a higher rate are different results

[Generation 88](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/notes/hw-runs/2026-12-29-gpu-batch-paired.txt) ran the four modes in order and then in reverse. Each cell gives the first and second four-second windows for that mode. Preparation measures elapsed time until rendering completes, including the engine. During an asynchronous retry this timer restarts and records only the second attempt. The submission rate and package power cover the entire measurement interval. The service can return the browser to event handling while the draw runs.

| Mode | Median preparation, ms | Submissions/s | Package W |
|---|---:|---:|---:|
| Staged application pictures | 9.57 / 9.55 | 56.31 / 56.63 | 10.66 / 10.65 |
| Direct pictures | 7.62 / 7.48 | 51.98 / 52.08 | 9.46 / 9.48 |
| Also reuse commands | 6.68 / 6.73 | 53.36 / 55.26 | 8.94 / 9.09 |
| Also dispatch asynchronously | 8.83 / 8.58 | 58.88 / 59.00 | 9.32 / 9.33 |

The staged runs recorded 465 submissions in total. The asynchronous runs recorded 486. Dividing measured package power by submissions per second gives about 188–189 mJ per submission with staging and 158 mJ with asynchronous drawing. These are whole-package estimates for one layout on one laptop. We did not control for temperature.

What did the restaged frames cost? The [intervals between browser callbacks](https://github.com/wesen/2026-12-24--f12-os/blob/e3c664fec38266fb6eb0e1d5284b338d240cf7ce/ttmp/2026/12/29/F12-ZERO-COPY--read-published-windows-directly-in-classic-thumbnails/scripts/06-gaps.py) include the time spent on discarded plans. Within the two asynchronous runs, 462 intervals ending in a direct result had a median of 16.65 ms. The 22 ending in a restaged result had a median of 18.90 ms. The remaining restaged result opened one run and had no preceding observation. These intervals include scheduling and refresh timing, so the difference cannot be attributed entirely to retry work.

We chose the last row for live animation because it delivered the most updates with lower package power than staging. Reusing commands without asynchronous dispatch had the lowest median preparation time. The preceding serial was visible at the controller on every observed submission in this test. This does not measure light from the panel or establish how a different scene will behave. The [system profile](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/notes/hw-runs/2026-12-29-gpu-batch-trial2.txt) still attributed 81 samples to cache flushing in the asynchronous run. A direct read can still require CPU work to make the data visible.

## Check the result

From the project root, run these checks against saved data without a laptop. The first checks pixels and the second reconstructs the performance table.

```sh
python3 ttmp/2026/12/29/F12-ZERO-COPY*/scripts/05-pixels.py
python3 ttmp/2026/12/29/F12-GPU-BATCH*/scripts/02-replay.py \
  notes/hw-runs/2026-12-29-gpu-batch-paired.txt
```

The [25 direct frames](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/ttmp/2026/12/29/F12-ZERO-COPY--read-published-windows-directly-in-classic-thumbnails/sources/11-pixels.txt) cover all three output slots. The GPU and software reference differed at 12,720 pixels. Every difference was consistent with choosing different nearest neighbours at an exact tie. There were no background differences. This is weaker than byte-for-byte equality.

On the laptop, close Scenes while both windows are moving. In the [recorded check](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/notes/hw-runs/2026-12-29-zero-release.txt#L19-L25), four browser surfaces disappeared and both source counters advanced. Reopening produced a fresh direct frame. A second close released the new surfaces too. That check cannot force a resize during a pending GPU read. The [host test](https://github.com/wesen/2026-12-24--f12-os/blob/46032d0e4c1ebf85ecc3c873556604f17991d094/book/kern/devloop/host/surfacetest.c#L569-L630) fixes that ordering deliberately and checks which pages survive.
