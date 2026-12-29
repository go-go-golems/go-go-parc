---
title: When a completed drawing may be shown
aliases: [Glimmung surface publication]
tags: [project, f12-os, graphics, compositor]
status: active
type: project
created: 2026-12-29
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# When a completed drawing may be shown

A program has lent a window to the GPU renderer. The renderer has just finished drawing a needle. Can that picture go straight to the screen? The answer depends on who owns the window, which image the renderer wrote and whether another operation still has to change the pixels.

> [!summary] On the Framework Laptop 12
> F12-STREAMS replaced the three local browser drawing endpoints with one. Compositor now owns transition selection and independently mounted clocks. Draw executes registered programs. Surface still decides whether a caller may use particular storage. The laptop [kept generation 77](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-keep77.txt) with browserflow, stored browser version 28. The integrated graphics measurements below came from generation 76. The only subsequent runtime change was to the shared JavaScript web client.

## What the kernel needs to remember

A service is a program that answers requests. The owner is the program that opened the surface. A grant lets another program draw into it without transferring ownership. Each allocation has a generation that distinguishes it from a later allocation using the same storage. The surface handle includes that generation. A slot selects one image within that allocation. We call the handle and slot together the target pair. A question is a request awaiting an answer. Its number identifies that one request. The same slot may participate in many questions over its lifetime. None of these numbers identifies a pose in an application.

Take surface 1537 from [the Tuner run](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-viz.txt). For a drawing into slot zero, the browser supplies a prefix of `[1537,0,` followed by the program name and coordinates. Slot zero is an example. The log reports the surface, not each slot. The [prefix reader](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/kernel/publication.h) accepts canonical unsigned decimal fields. The prefix is an opening bracket, an unsigned 32-bit handle, a comma, an unsigned 32-bit slot and a comma, with no spaces. Only zero may start with a zero. The host test rejects `[257,00,` and accepts `[257,0,`. The kernel copies just enough to form `[1537,0]`.

[The message code](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/kernel/message.c) checks the caller's live surface, restricted Draw grant, available slot and absence of another pending publication for the same owner and pair. It submits Draw's question. Only the process that took it can answer. A failed answer returns to the caller. Success changes the expected service to Surface and sends the stored pair as the arguments to show. The caller cannot name an arbitrary follow-up operation. There is no intermediate browser callback.

If the owner retires the allocation before the show is handled, [surface_show](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/kernel/surface.c) checks the caller and handle again. A new allocation cannot inherit an old answer merely because it also has a slot zero. If Draw repeats the answer after the question changes service, it no longer owns the reply. Reusing the existing question table avoids managing a second set of tokens with separate expiration.

What would a rejected show look like? Reading the kernel and [browser bridge](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/user/browser/glimmung.cc), a failed show or expired question delivers a failure to the bridge. The bridge returns an empty object to a still-waiting page and drains other outstanding work before closing. A cancelled page request needs no further answer. A duplicate Draw answer generates no second page response.

There is one more constraint on reuse. Suppose Room has two drawings underway. Surface answers the first and lists slots one and two as free. The next drawing already uses slot two but has yet to reach Surface. [ImageStream::Answer](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/user/browser/image_stream.h) removes the outstanding slot from the returned set. Only slot one can be reused. Closing the stream stops new work and drains pending answers. [The host test](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/host/dialtest.cc) exercises reordered answers and duplicate delivery. These are controlled tests of the bridge. The laptop run did not force a kernel timeout at each stage.

## Which producer needs the reply?

| Producer | Work remaining after the GPU finishes |
| --- | --- |
| Direct Tuner and direct Room | The authorized show can follow immediately. |
| Viz echo | The browser reads the completed image and mixes the preceding needle into it. |
| Room Together | The browser copies active pixels and moves controls in the same paint cycle. |
| Paper Clock | Compositor checks that the mount is still current before showing the picture. |
| Mixed graph | A later pass samples the intermediate result. |

Forcing every drawing through automatic publication would expose an unfinished effect. Making the browser answer every direct drawing would add a wake solely to forward the handle and slot. Both cases use the same [registered Draw submission](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/js/services/draw/service.js). The distinction is whether the caller needs the completed image first.

On generation 76 with echo enabled the Tuner reported 14 visible Viz pictures. On returning to direct drawing the Viz count stayed at 14 while the visible total advanced from 44 to 58. The mixed graph [sampled white on cyan and red on black](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-mixed.txt) and returned to zero live test surfaces. Room [matched 42 sampled poses](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-room.txt). The hit on Driglamo reported body and control pose 346. This measures agreement in a browser callback. Determining which picture the display was scanning at the instant of touch would require a presentation identity associated with that input.

## Two clocks and a meter on generation 76

[Two clocks](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-clocks2.txt) shared the same registered dial. In one interval the sweep count rose by 120 and the second clock by two. Closing the second twice returned false on the duplicate request. The first clock reached 1,687 visible pictures. After a compositor restart [replaced surface 2306 with 3585](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-restart.txt), we hid the desktop. While [hidden behind text](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-hidden.txt), the remaining clock held at 2,167 completed pictures across the two samples. It resumed on return.

A fourth producer took only a [short desktop script](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/ttmp/2026/12/29/F12-STREAMS--give-drawing-and-presentation-one-surface-lifecycle/scripts/05-meter.py). It sampled the sweep count and supplied six points to the existing scale program. The first picture established the mount. The [next two were visible](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-meter.txt) on surface 3842. Reusing a registered package needed no new service method, browser dispatch or kernel message. A new shader still needs a trusted program registration. Adding a new timed source also requires a scheduling rule.

## Why the page showed no choices

[Compositor](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/js/services/compositor/service.js) now owns the saved selection, chance list and temporary trip to the other view. Draw keeps a prepared player and receives the time-critical kernel request directly. In [the generation 76 Letters test](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-classic.txt), each direction delivered 26 pictures with zero missed frames. First pictures took 22.235 and 30.004 ms against the existing 50 ms deadline. The two-choice test [alternated Letters, Globe, Letters](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-chance.txt).

Yet Classic's Draw page displayed [zero cards](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-draw-ui.txt). Its generated client handed the shared encoder three undefined parameters. Joining the resulting strings made the invalid expression `passage(, , )`. The [shared web client](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/book/kern/devloop/js/www/ui.js) now emits explicit undefined arguments. [All twenty cards](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-web-test.txt) appeared on generation 77.

Try Classic → Compositor. Expand the tile, read Layers, open Clock in Paper and return. The inspector itself can change Desk. For the isolated observation see [121 additional visible clock pictures and zero browser pictures](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-compositor-76-clock.txt). Classic → Draw still holds the transition gallery. Tests → Film and sound test now holds the media fixture. Its [resource check](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/notes/hw-runs/2026-12-29-streams-film.txt) covers files and byte ranges, not playback quality.

The [ticket](https://github.com/wesen/2026-12-24--f12-os/blob/67ade0800dada0cfbe00bfa280df57af7ea27cd9/ttmp/2026/12/29/F12-STREAMS--give-drawing-and-presentation-one-surface-lifecycle/index.md) contains the design, review, scripts and failed probes. Read [[PROJECT REPORT - F12-OS - Which path changed the picture]] for the meaning of the counters.
