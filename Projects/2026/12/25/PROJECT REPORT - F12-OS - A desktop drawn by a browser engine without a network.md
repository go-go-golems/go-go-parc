---
title: "F12-OS: A desktop drawn by a browser engine without a network"
aliases:
  - F12-BLINK-DESK report
  - Glimmung's desk on its own screen
  - Blink as a service
tags:
  - project
  - operating-systems
  - blink
  - window-system
  - input
  - memory
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# A desktop drawn by a browser engine without a network

Glimmung is a small kernel for the Framework Laptop 12. Its services are separate programs, and most of them have a page that shows what they do. One service, the *desk*, puts these pages into windows. Until 25 December 2026 a browser on another computer had to draw all this, because the laptop's own screen could show only text.

Since that afternoon the laptop draws the desk itself. A program with Blink inside, the part of Chromium that turns HTML into a picture, runs as one more service. This report explains what had to stand around the engine: something that answers its requests, a rule for who has the screen, a way to paint only what has changed, and a limit for its memory. It also tells how we know that the picture is right, and which measurements were wrong.

> [!summary]
> - An engine asks for addresses, not for a network. One object inside Blink receives all its requests. If that object sends a message to another program, pages work unchanged, and there is no way out of the machine.
> - The key that takes the screen away from a program must be looked for before any program sees it. Otherwise it fails when it is needed.
> - A page that hangs takes the whole desk with it. For our own pages that was still the better choice: one program needed a third of the memory of seven.
> - A program that is started again by itself hides that it had ended. Our tests looked at the screen and were satisfied; the log knew better.
> - Some of the most surprising numbers were faults of the measurement and not of the program.

![The upper part of the desk on the laptop's own screen, 25 December 2026, 15:28, copied from what the panel got](_assets/f12-desk-on-the-laptop-upper-part.png)

**Status.** The desk has run on the laptop since 15:28, and a person has used it there. What was added after that (a size that stays, the start after a power-on, local time) has passed its tests in the simulator only. The code is in a private repository; short excerpts are shown here. How the engine came to run on this kernel at all is the subject of [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux]].

**A warning about the engine.** It is Chromium 122, without the security fixes that came later. It gets only pages of this project, never one from the Internet. Section 2 shows what enforces this.

## 1. What an engine lacks

A *browser* is a large program around an engine. It opens connections, keeps data on the disk, draws the list of a `<select>`, and decides which window has the keyboard. What we had was the engine alone. A colleague had linked Blink into one static file that could show one page packed into one file.

So the first step was a count and not a plan. A script read our 88 files and listed what they ask of a browser. Most of the long list came down to three things:

1. **Something that answers requests.** Scripts, styles, fonts, `fetch` and the live stream of events all ask for an address.
2. **Frames.** Each window of the desk is an `<iframe>` with an address of its own.
3. **Small services**: `localStorage`, the list of a `<select>`, the shape of the pointer.

There was another way: to pack each page into one file, with a function of our own instead of `fetch`. Then every page would exist twice, and a page that somebody sends to the running system would not appear on its own screen. We rejected it.

## 2. A door instead of a network

Blink asks its *client*, the program around it, for a loader. If the client gives one, the network is not used. Chromium's own tests live from this. Our loader gives each request a number and passes it on:

```cpp
if (!url.IsValid() || !url.ProtocolIs("http") || url.Host() != "glimmung" ||
    url.HasPort() || !url.User().empty() || !url.Pass().empty()) {
  app->Log("refused, not an address of this machine: " + …);
  return false;
}
…
app->callbacks.request(user, id_, method, path, body, length);
```

Follow one request. A page contains `import { ask } from "/ui.js"`. Our pages have the invented address `http://glimmung/`, so Blink wants `http://glimmung/ui.js`. The check passes, and the program sends a message to the service `web`: *request*, `GET`, `/ui.js`. The same service answers browsers on other computers over HTTP. Its functions write into an object with `write` and `read`, and for a message it gets another such object. The answer is the same bytes, with the head that HTTP has.

```mermaid
flowchart LR
    P["page in a frame:<br/>fetch('/services/battery/…')"] --> D["the door:<br/>is it this machine?"]
    D -->|"no"| X["refused"]
    D -->|"message: request"| W["service web"]
    W --> S["battery, log, …"]
    W -->|"answer: bytes, more?"| D
    N["browser on another<br/>computer"] -->|"HTTP"| W
    style X fill:#f5d6d0
    style D fill:#dfe8c9
```

**Who asks for the next piece?** An answer can be long, or never end, like the stream of events. The service could send each piece as an event. Then it would never learn that the listener has gone, and a fast log would fill the memory of a slow reader. So the browser *asks* for each next piece. At most one is on its way, and a stream that nobody asks for ends after 30 seconds.

**Nothing from outside.** There is one exit, and the check in front of it compares the parts of the parsed address and not the text: `http://glimmung@example.org/` begins like ours and leads to `example.org`. Behind it the kernel gives this program no network at all, so a mistake in the check would end in a "404" of our own service. A test page tries 28 ways to reach a second server, among them pictures, fonts, forms, redirections and `import()`. The second server is on the same computer, so a missing network cannot be the reason for a failure. It saw nothing.

*What holds elsewhere:* an engine for documents does not need the right to open connections. Whoever embeds one can give it a single function for requests, and then has one place to read when the question is what it can reach.

## 3. One program or seven

Each window could be a program of its own, or all could be frames in one. The rule was fixed before the measurement: one program, if it needs less than half the memory of seven and no more processor time.

| the desk and six pages, on Linux | memory of its own | processor time each second |
|---|---|---|
| one program | 42.5 MiB | 4.7 ms |
| seven programs | 133.8 MiB | 8 ms |

One program also means no program that combines pictures and no memory shared between programs. The price: a page that crashes Blink takes the whole desk with it. Never a service, because the pages only show, and the state is in the services. For pages that are not our own the choice would have to be made again.

So the question became what happens *when* it ends, and that belongs to the screen.

## 4. Who has the screen

Three want it: the text, the screensaver, the desk. The text is what a person needs when something is broken. This must hold when the desk itself is what is broken, and that decides where the switch is.

If Blink looked for a key that brings the text back, an endless loop in a page would make this key useless. So the kernel looks, at the place where bytes of the keyboard become keys, before any program gets them:

```c
/* a key that brings the text back means nothing else */
int whose = canvas_key(e.make);
if (whose == KEY_NOBODY) continue;
whose = whose == KEY_DESK ? DESK : TEXT;
if (either && e.make && meta && canvas_switch()) {
```

There are two queues of keys, one for the text and one for the desk, and a key goes to the one that is seen at this moment. Three details were not obvious:

- Who loses the screen in the middle of a key combination has seen the first key go down and never sees it go up. It would believe that the key is held for ever. So the kernel puts "up" into the queue that loses.
- The program must learn that its picture is seen or hidden. A separate event could arrive before or after the keys around it. These two notices travel in the queue of keys, so their order is right by construction.
- Being seen is not the same as having been *chosen*. After the screensaver the desk is seen again, and nobody has chosen anything. This mattered when the choice was to be remembered over a power-off (section 7).

**Breaking it on purpose.** A test runs `for (;;) {}` in a page, in the simulator. The kernel ends every program that computes for 2 s without a pause. After 2.3 s the text was back. The kernel started the program again, and 0.4 s later the desk was there with the same windows, because a person had chosen the desk before. After three failures in a row it gives up, and the text stays.

## 5. Only what has changed

The picture has 1920 × 1200 points, 2.3 million. A clock that changes one digit should not cost all of them. After layout, Blink has a list of what is to be drawn, and Chromium has a class that compares two such lists and gives the rectangles in which they differ (`RasterInvalidator`). We use it for the one picture that we have. Only these rectangles are painted, and only they are copied to the screen. A letter typed into the search field is one rectangle of 577 × 21 points, 0.5 % of the screen.

The rest of the loop follows from one wish: a laptop that shows a still picture should sleep.

```text
loop:
    wait until: a message, or Blink's next task is due, or the next picture
    take every message that is there
    let Blink run what is due
    if it wants a picture, and the last is 16 ms old (a key or a click need not wait):
        lift the pointer, paint the rectangles, put the pointer back, show them
```

**275 ms, and not where I looked.** At first a whole picture took 275 ms on Linux. I guessed text. A profiler that notes a thousand times in each second which function is running said otherwise: 77 % of the samples were in `SkMaskBlurFilter::blur`, the soft shadow around each window. Skia, Blink's library for drawing, can blur a small rectangle and stretch it, because the edge of a shadow repeats itself. Chromium switches that off in a setting. One changed line made 275 ms into 40.

## 6. A limit that ends somewhere

Glimmung promises a program a certain amount of memory and no more. In all tests 128 MiB had been enough. Then I pressed Control and `+` forty times to find a lost key press. The key was not lost. The desk had ended in between:

```text
browser: V8 javascript OOM (Committing semi space failed.).
devloop: service browser: ended: breakpoint, at 0x1756d75
devloop: service browser: a new instance runs, 10 bytes of text
```

It came back so fast that I had not seen it. Blink keeps much that it could make again: shadows, the shapes of letters in each size, compiled scripts. In Chromium the browser says when memory is short. Here nobody did. Three changes followed: the limit for such a program is 256 MiB, the kernel tells a program how many pages it may still have, and at half of its limit the program empties these stores.

The first rule for that was wrong as well, and only on Glimmung. It said: when more than half is taken, trim, at most every 30 s. On Linux, what lay in memory fell by a third. On Glimmung the count hardly moved, from 128 to 124 MiB, because a page that is given back stays *promised*: the program may touch it again without asking. The rule would have trimmed for ever. Now it trims at half, and again after each further 16 MiB.

*What holds elsewhere:* "used" and "promised" are two quantities, and a limit applies to one of them. A program that reacts to its limit has to watch the same one. And a service that restarts itself needs a test that asks how often it has started.

## 7. What a person has chosen

The panel has 186 points on an inch, about twice as many as a page expects. From the height of a letter I calculated that everything should be 1.5 times as large. The first person who used the desk on the laptop made it smaller three times, to 0.75, and wanted that size. The arithmetic had answered whether a letter can be read. It could not say how much somebody wants to see at once.

So a choice has to stay, also when the laptop has been off. Glimmung has a service that keeps the settings of the others on a memory card. The two agree without a master: each knows for every value when it was changed, and the newer one counts. After a power-on the card has the newer one, and after a change the program.

This gives a desk that is there after the laptop is switched on, and it changes a rule. "The desk never takes the screen by itself" became "only if a person has chosen it, now or before". Until the desk has painted its first picture there is text, and if anything on the way fails, there still is.

**Which time is it there?** The laptop's clock counts in UTC. Local time needs the offset and the moments at which it changes, for each zone of the world. Linux has a list of them, 506 files on my computer. Glimmung has none and does not get one: every browser has the list, and a browser on another computer also knows where it is. The first one that opens the desk computes the changes for its own zone, from two years ago to ten years ahead, and sends them once. For New York these are 25 pairs of numbers, 514 bytes. It finds them by asking for the offset week by week, and halving the week in which it changed.

Checked against an independent list, 2,000 moments in each of seven zones, none was wrong. Two of the zones were chosen to break it: in Morocco the clocks change twice within some weeks, and on Lord Howe Island by half an hour.

One trap was in the order of things. A page that says its zone directly after the start would be *newer* than the setting on the card, which arrives some seconds later, and would replace what somebody had chosen. So a page does not say it in the first minute.

![The start menu, drawn by Blink in the simulator, at the size that was chosen on the laptop](_assets/f12-desk-start-menu.png)

## 8. How we know that the picture is right

"It looks right" is not a result. The same steps run in our program and in an ordinary Chromium without a window. Compared are the place and size of every element, and the two pictures, averaged over squares of 8 × 8 points. The limits were written down before there was a picture: 98 % of the elements in the same place to within one point, and at most 1 % of the squares different by more than 16 of 255.

The first comparison found 24 of 169 elements elsewhere. The fault was in the *other* browser: without a window it rounds the width of letters to whole points, and the tool that drives it hides scrollbars. With both switched off, all agree. At 0.75, 454 elements of two arrangements are in the same place, and no square differs.

At 1.5 the comparison did find a fault of ours. Scrollbars had 10 points instead of 15. Blink asks its client for their scale, and our client had never answered.

*What holds elsewhere:* a comparison with a reference tests both sides, and the difference can be in the reference. This is a reason to explain each one, not to raise the limit.

## 9. On the laptop, and one number that was probably wrong

| 25 December, while a person used the desk at 1.5 | |
|---|---|
| sending the program once, 125 MB over the network | 10.2 s |
| the first whole picture | 16 ms |
| a picture on average, 163 of them | 2.3 ms |
| the longest picture | 163 ms |
| from an input to its picture, 149 inputs | half within 12.4 ms, nine of ten within 16 ms |
| the slowest input | 902 ms |

The rule from the design was 50 ms for nine of ten. But where did 902 ms come from, if no picture took longer than 163?

The program noted the moment of an input and stopped the clock at the next picture. Shift alone changes nothing on a page, so there is no picture that belongs to it. The clock ran on until some other picture came, for the numbers in the bar or the battery, up to a second later. On Linux, ten presses of Shift showed this: "inputs" of up to 1,005 ms. An input after which nothing is to be painted is now counted by itself.

Whether the 902 ms on the laptop were such a key is a conclusion and not an observation. The old count did not record *which* input was the slowest. The new one records it, with the parts of its picture. That is the more useful correction: about a maximum without its cause one can only guess.

If the explanation is right, the other figures of that row are upper limits, because more false long times can be among the 149.

## 10. What to keep

- Give an embedded engine one function for requests. It replaces the network, and it is the one place to check.
- A key that must always work belongs below everything that can hang.
- Notices about the screen belong into the same queue as the keys, so that both agree about the order.
- Fix the rule before the measurement, also for a decision such as one program or seven.
- When a number surprises, ask first how it was made. The 24 elements in another place were the fault of the reference, and the 902 ms were probably the fault of the count. The scrollbars were ours.
- Write down with each maximum what caused it.

**Open.** An endless loop in a page has not been tried on the laptop. Nor has anything of section 7. What lies in memory after a trim rose from 40 to 51 MiB in 100 rounds of changing windows and sizes; no document stays, and where it ends is not known. At 0.75 a page has four times as many CSS pixels as at 1.5, and what that costs is not measured. The kernel's drivers can use the graphics unit to copy, which would free the processor from the last step; painting stays with it.

## 11. Added on 26 December: an error message that nobody could see on the page

On the afternoon of 25 December the laptop's log contained this line 635 times:

```text
browser: … ERROR:cached_storage_area.cc(747)] Corrupt data in domstorage
```

The desk looked right. No page had complained. Still, a program that says "corrupt" 635 times is describing something, and the question is what.

A page can keep small texts in two places. `localStorage` stays and is shared by all windows of one origin. `sessionStorage` belongs to one window and ends with it. In Chromium both are kept outside the page's own process, and the engine, Blink, holds a copy, so that reading is fast. If the outside changes, the copy must hear of it. So there are notices: "this key has changed", "this key is gone", "all is gone".

Our program answers both storages itself, as section 1 says, and it sent these notices for both. That was wrong, and in three different ways:

| Notice for `sessionStorage` | What Blink did |
|---|---|
| "this key has changed" | It read the bytes as if they came from `localStorage`. There, the first byte says how the text is stored. `sessionStorage` has no such byte. The result was the message |
| the same | A key that cannot be read becomes the empty text. The page's copy received an entry with the name `""`, which nobody had made |
| "all is gone", after the page itself had called `clear()` | It emptied the copy a second time. A value that the page had written directly after `clear()` was lost |

The first two were found by reading the two files side by side. The third was found by a test only. The function for "all is gone" does not look at the kind of storage, so nothing in it catches the eye. A script did `clear()` and `setItem("b", "3")` in one go, and `b` was not there.

The correction is to say nothing. Chromium's own class for `sessionStorage` does not pass on a change that the page has made itself, because only one window has this storage, and it knows already what it did. Before the change five of 13 checks failed, and after it none.

**Why had nobody noticed?** The comparison of section 8 looks at places, sizes and pictures. A page does not show an empty key. The engine's messages were looked at on the desk computer only when the program ended. The engine contains checks that would have stopped it at the first such notice, but they exist only in builds for debugging, and ours is not one. So one witness could not see it, one was asked too rarely, and one was missing. The laptop's log, which is read for other reasons, was the fourth.

The lost value is the serious part. A page that empties its storage and fills it again in one go is ordinary code. It would have worked in every browser and failed on this desk, without any message about the loss.

Two smaller things came from the same hour. A frame hears of changes in a storage only after it has used that storage once; the first version of the test did not know this and reported a fault that was none. And the file that is meant for the laptop now has a place of its own, whose name contains its checksum and which nobody can write to. Before, each new link wrote over the file for which a checksum had just been reported.

## Where to read

- Repository: `/home/manuel/code/wesen/2026-12-24--f12-os`, ticket F12-BLINK-DESK (guide, diary with the failures, scripts 01 to 27).
- The program: `book/kern/devloop/user/browser/`, about 5,000 lines, more than half of them the part inside Blink. The door is `blink/door.cc`, the loop is `main.cc`.
- The kernel's part: `kernel/keys.c` and `kernel/canvas.c`.
- Chromium 122.0.6261.171: `core/loader/loader_factory_for_frame.cc` for the client's loader, `platform/graphics/paint/raster_invalidator.h` for the rectangles.
- [[PROJECT REPORT - F12-OS - A browser engine on a kernel that knows no call of Linux]]
- [[PROJECT REPORT - F12-OS - When a display engine reads the picture]]
