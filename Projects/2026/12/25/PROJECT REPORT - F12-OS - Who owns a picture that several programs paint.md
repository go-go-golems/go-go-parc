---
title: "F12-OS: Who owns a picture that several programs paint"
aliases:
  - F12-OS surfaces
  - Compositing in a small kernel
  - A window is a layer, a clip and a moment
tags:
  - project
  - operating-systems
  - graphics
  - compositor
  - microkernel
  - measurement
status: active
type: project
created: 2026-12-25
repo: /home/manuel/code/wesen/2026-12-24--f12-os
---

# Who owns a picture that several programs paint

F12-OS is a set of small kernels, written for one laptop and explained in a textbook. The laptop is a Framework Laptop 12 with a 13th-generation Intel processor. Its largest kernel runs a desk, Glimmung, on the laptop's own screen. Until this work one program painted all of it. This report describes how each program that draws became a process of its own, and how one place makes a single picture of the screen from all of theirs. The questions are who owns the memory, who decides about time, what remains when a program ends in the middle of its work, and what all of this costs when nothing moves.

> [!summary]
> - The kernel owns the memory of every window's picture and lends it to the program that paints. So a program can end at any moment, and its last finished picture is still there.
> - From an ordered list of windows follows exactly one source for each point of the screen. Each point is copied once, and a menu over a film needs no picture of its own.
> - A program hands over a picture with the moment at which it should be seen, and hears afterwards when it was. One mistake in that answer made pictures look a frame late that had been in time.
> - In 1,442 pictures of a moving pattern at 30 a second, none was left out, and the worst was 4.9 ms from its moment. The slowest round of copying took 0.56 ms.
> - The desk at rest painted 153 pictures in 12 seconds. 144 of them came from one line of CSS, and not from the design of the windows.

**Status.** 25 December 2026. Windows of programs run on the laptop, with the desk's menu above them. A window inside another one, for a film in a page, has been shown on the laptop with plain rectangles, and has not been scrolled there yet. Keys and fingers in such a window have been written and not tried. The watts have not been measured: section 9 has the place for them. All times come from one laptop on one evening.

## 1. Why one painter is not enough

Glimmung's desk is a web page. The program `browser` contains the engine Blink, reads the page, and paints it into a *canvas*, memory for the whole screen of 1920 × 1200 points at 4 bytes each. Each window of the desk is an iframe in that page. The kernel copies what has changed from the canvas into a picture for the display engine.

For pages with text and buttons this is good. It fails for a film. A film brings 30 pictures a second, and each would wake Blink's program and pass through its script, its layout and its painting, together with everything else on the desk. It fails also for a page from the Internet: when that page keeps the program busy, the whole desk stands still.

So each program that draws should be a process with its own memory and its own time. Then somebody has to make one picture of the screen out of many. This is **compositing**. The work splits into three parts, and each part belongs to whoever has the knowledge for it.

| Part | Who | Why there |
|---|---|---|
| paint the content of a window | a program | it may be slow, hang or end, and only its window suffers |
| decide where windows lie and what covers what | the desk's page | it has the layout; nobody else knows where the menu is |
| copy points into the picture of the screen | the kernel | it alone knows which picture the display engine reads and what the other ones lack |

![The desk at 18:01. A small C program paints the large window, 1280 × 720 points, 30 times a second. All the rest is painted by the program browser.](_assets/f12-surfaces-first-window.png)

## 2. What the kernel had already

Three things were there before, and the design rests on them.

**Several pictures of the screen.** The display engine reads a picture 60 times a second. Each reading is a **frame**, 16.67 ms long. The kernel writes into a picture that is not being read, then gives the engine its address. The engine takes the new address at the start of the next frame. The report on the display engine describes this exchange.

**Marks.** After an exchange, each of the other pictures is out of date in some places. For every picture the kernel keeps one bit for each piece of 16 points in a row: does this picture lack the newest content here? Before a picture is shown, only its lacking pieces are copied. Where nothing changed, nothing is copied.

**Messages.** A program asks the kernel or another program a question and continues. The answer comes later as a message. No program stands still inside a call for the duration of a frame.

## 3. A surface: memory that is lent

A **surface** is memory for one to four pictures of one size. The kernel allocates it, clears it, and maps the same physical pages into the program:

```text
open [1280, 720, 3, "xrgb"]  ->  { surface: 257, stride: 5120, at: [three addresses] }
```

A row has 1280 × 4 = 5,120 bytes, a picture 5,120 × 720 = 3,686,400, and three pictures 10.5 MiB. The kernel and the program see the same memory, so handing over a picture copies nothing.

Ownership could be the other way round: the program allocates, and lets the kernel read. The difference shows when the program ends. Its address space is taken apart, and memory that it owned goes back with it, possibly while the kernel still needs the picture for the screen. With memory that the kernel owns, the end of a program removes a mapping and nothing else.

Why more than one picture? While one is being seen and a second waits for its moment, the program needs a third to paint in. With a single picture it would have to stop until its work had been seen, or it would paint into a picture that is on the screen.

The rule that keeps pictures whole is short: **a program paints only into a picture that the kernel has named as free.** The kernel does not enforce it. A program that breaks the rule spoils its own window.

## 4. One source for each point

The desk gives the kernel a list of **layers**, the lowest first. Each entry has a surface, the place of its upper left corner on the screen, and a **clip**: the only part of the screen in which this layer may be seen.

```text
surface   corner       clip (x, y, w, h)
257       578, 200     578, 200, 1280, 720
0         0, 0         300, 400, 420, 500
```

Corner and clip are separate because a page can scroll. If a window has moved up by 100 points behind the edge of its page, its corner has the coordinate y − 100 while the clip begins at the edge. The program is told nothing about this. It paints the same picture as before.

Surface 0 stands for the desk's own canvas. That canvas is the lowest layer of all, and it can appear in the list a second time, as a piece above the windows. The menu is such a piece. Blink has painted the menu into the canvas anyway, and the entry says that in this rectangle the canvas wins again. A menu over a film therefore costs one entry in a list.

The kernel turns the list into a **cover**. It collects the upper and lower edges of all clips and cuts the screen into bands of rows at these lines. Within a band the same layers are present in every row, so one list of columns describes the whole band:

```text
rows    0 -  199   desk
rows  200 -  399   desk | 257 from 578 | desk from 1858
rows  400 -  899   desk (menu) to 719  | 257 from 720 | desk from 1858
rows  900 -  919   desk | 257 from 578 | desk from 1858
rows  920 - 1199   desk
```

From this follows for every point the one layer that is seen there. No point is painted first by the film and then again by the menu. That matters for more than time. If the kernel painted from the back to the front into a picture that is being read, the film would flash through the menu.

The same structure answers what has to be copied when a window moves. Two covers are compared, the old one and the new one. Where both show the same point of the same picture, nothing is marked. Elsewhere the piece is marked. A host program checks all of this against a slow, simple calculation of each point: after 3,000 random changes of the list, no point was wrong, and nothing was marked when nothing had changed.

One limit follows from this design. Every layer is opaque. A window with a shadow or a transparent edge would need two sources for one point. The desk paints its shadows into its own canvas, where they end at the edge of a program's window.

```mermaid
flowchart LR
    P[pattern, a C program] -->|paints| S[surface 257, kernel memory]
    B[browser, Blink] -->|paints| C[canvas of the desk]
    D[desk's page] -->|list of layers| K[cover: one source for each point]
    S --> K
    C --> K
    K -->|only marked pieces| H[hidden picture of the screen]
    H -->|address, at the next frame| E[display engine]
```

## 5. A window in the page, and a window that moves

For whoever writes a page, a window of a program is an element like any other: `<program-window>`, with a place, a size and the number of a surface. The desk's page collects these elements from all of its frames, adds what lies above them, and sends the list to the kernel by way of the browser program.

The difficult case is a window that is dragged. Two things change, and different programs hold them. The frame around the window is painted by Blink into the canvas. The film's place is a number in the list. If the list took effect at once and the canvas a frame later, the film would run ahead of its own frame. So the list can be given *with* the next picture of the canvas. The kernel keeps it aside until that picture arrives and applies both to the same picture of the screen.

A change of size is solved without any such agreement. A surface never changes its size. The program opens a second one, paints it, shows it once, and then asks the kernel to **exchange** the two. The new surface takes the number and the place of the old one, whose memory goes back. Until that moment the old picture stays. The desk's wish for another size is only an event, so a program that hangs keeps its old size, and nobody waits for it.

## 6. A picture has a moment

A film with sound knows for each picture when it should be seen. The program says so when it hands the picture over:

```text
show [257, picture 1, moment]
   -> { shown: when its frame began, or 0; seen: true; free: [0, 2] }      later
```

The panel cannot show a picture at any moment, only at the start of one of its frames. Before each frame the kernel takes the newest picture whose moment is not later than the start of that frame plus half a frame. Half a frame turns "the next one" into "the nearest one", so a picture is at most 8.3 ms too early or too late. If two pictures of a surface are due for the same frame, the older is left out. To show both, one after the other, would make the film later with every such delay while the sound continues.

The answer comes only after the frame with the picture has begun. It carries three facts that a player needs: when the picture was seen, whether any of it was visible, and which pictures may be painted again.

### The answer that was wrong

Three rules had been fixed before the first run on the laptop: no picture left out, none more than 9 ms from its moment, and the kernel never busy with it for longer than 2 ms. The test was a pattern of 1280 × 720 points with 30 pictures a second.

The first run left out none of 242. But one picture was reported 18.2 ms from its moment, and three more, at worst 34.8 ms, while the window moved. The second rule was broken.

The first suspicion was the scheduler: a program that has used up its turn may wait for up to 20 ms. To decide it, the program noted three times for each such picture, relative to its moment. Here is one of the five from the next run, in milliseconds:

| Event | Time |
|---|---|
| the program hands the picture over | −34.3 |
| the kernel takes it for the next frame | −18.8 |
| the next frame begins, by calculation | −2.2 |
| the answer says it was seen | +14.5 |

The program was early, and so was the kernel. The last two lines differ by exactly one frame of 16.7 ms. An error of a whole frame points at counting and not at a delay. The sequence was this:

```text
film's picture copied for frame F
frame F begins                         the film's picture is on the panel
the desk paints something              another picture of the screen, for frame F + 1,
                                       and it contains the film's picture as well
the kernel notes: seen in frame F + 1
```

The code raised the frame's number whenever a picture of the screen containing the film was shown. It had a reason for that: if a copy takes so long that a frame passes meanwhile, the number has to be corrected. But only the *first* picture of the screen that contains the film says when it was seen first. Every later one contains it too.

The wrong answer had a consequence. The program painted its next picture only after the answer to the one before. One of the five pictures really was late, because the answer before it had come two frames too late.

With the repair, the laptop showed 660 pictures in a window that stood still and 782 around four changes of size. None was left out. The worst was 4.9 ms from its moment. A test that needs no hardware contains the sequence above; it failed before the repair and passes since.

## 7. When a program ends in the middle

The kernel learns that a program has ended when it removes the process. What it does with the surfaces depends on what the program was doing at that moment.

| The program was | State of its surface | What is seen |
|---|---|---|
| painting picture 2, while picture 1 is seen | picture 2 was never handed over | picture 1 stays; the half-painted one is never shown |
| waiting, with a picture handed over and not yet taken | the question has nobody to answer | the waiting picture is dropped, the last one that was taken stays |
| waiting, with a picture already copied for the next frame | the copy is in the screen's picture | that picture is seen and stays |
| holding a surface with only one picture, and painting | the picture is half new | the finished part so far may appear when its place is copied again |

The memory remains as long as the desk's list names the surface. When the desk has removed the window and its new list takes effect, the kernel looks for surfaces that have no program and appear in no list, and frees them. This happens in one function, and that is deliberate. An engine of the graphics hardware may be reading or writing the same memory. The function first asks whether the engine has let go. If the engine does not stop, the memory is lost until the next start. A lost piece of memory is a smaller fault than a piece that is given to somebody else while an engine still writes into it.

A program that hangs is the same case without an end. Its last picture stays. Its keys and clicks go into its letter box as events, and at 64 unread ones the oldest is discarded. Neither the desk nor the kernel waits for an answer.

The other direction was the dangerous one. The program that ends or steps aside may be the desk itself. When the screensaver takes the panel, the desk's canvas is no longer the lowest layer, but the list of windows is still there. The kernel's copy loop would have looked up the points between the windows in a canvas at address 0, inside the kernel. This was found by reading the code and has never happened on the laptop. The two functions that lead there now ask first whether the desk is on the panel. The test opens a window, lets another canvas pass, ends the window's program meanwhile, and brings the desk back.

## 8. A surface as a part of another one

A page from the Internet is one surface, painted by its own program. A film in that page is painted by the 3D engine and arrives 30 or 60 times a second. It would be wasteful to paint it through the page. As a second surface it raises the problem of section 5 again, one level deeper: when the page scrolls, the film has to move in the same frame as the text around it. The desk cannot help, because it does not know what is inside the page.

So a surface can have **parts**. The program lists them just before it shows its next picture:

```text
parts [page, film, 40, 300,  40, 300, 640, 360,     the film, in the page's own points
             0,     0,   0,  40, 620, 640,  40]     a piece of the page above the film
show  [page, picture, moment]
```

The list takes effect together with that picture of the page. The kernel puts the parts directly above the page's layer and cuts each clip to the area in which the page itself may be seen. The desk still knows a single window. The number 0 means here what it means for the desk: a piece of the picture below, above the parts before it. A page needs this for the controls over a film.

Three decisions deserve their reasons:

- **The list has no picture number for the film.** An earlier proposal had one. But a picture that is shown through the page's list has no question of its own, and so its program would never hear when it was seen. The film keeps its own `show`, its own moments and its own answers. Only its place follows the page.
- **The list counts even if its picture of the page is left out.** Suppose the page hands over two pictures for one frame, the older with a new list and the newer without one. The newer was painted by a program that had already moved the film. So the kernel applies the newest list up to the picture that it takes.
- **A part must belong to the same program.** Then the desk needs no rule for films of others, and both end together.

While the page stands still, the film shows its pictures alone, and nothing of the page is copied. On the laptop, a window with a rectangle in it and a strip of the window above that rectangle had the calculated colour at six points.

## 9. What it costs

The copying runs in the kernel's one loop, which also carries the network. Therefore the longest round counts more than the average. All rows are measured on the laptop, and in all of them the processor does the copying.

| Scene | Rounds | Average | Slowest |
|---|---|---|---|
| 1280 × 720, still, 8 s | 346 | 569 µs | 1.35 ms |
| 702 × 355 as a tile of the desk, 13 s | 196 | 279 µs | 0.56 ms |

The first row has more rounds than the film has pictures, 346 against 242. The others belong to the desk, which was painting something of its own. That led to the next section.

**Watts: not measured yet.** A script is ready. It compares three scenes, 20 s each, in three rounds with changing order: the window without a picture, with a picture that stands still, and with 30 pictures a second. Written down before the first run: no difference between the first two, and less than 0.5 W for the third.

> [!todo] To be filled in after the measurement
> | Step | Processor's package | Register 64Dh, the laptop | Verdict |
> |---|---|---|---|
> | no picture → a still one | … W | … W | … |
> | a still one → 30 a second | … W | … W | … |
>
> A difference counts if all three values of one scene lie on the same side of all three of the other, and if it is at least three times the widest spread within a scene.

## 10. The desk at rest painted 153 pictures

Compositing in the kernel costs nothing at rest: no picture is due, no list has changed, and the loop does not wake for it. Then the desk's own program was asked how often it had painted while nobody touched the laptop. The answer had two parts, on two occasions.

**A sign that faded.** 308 pictures in 5 seconds, all of them for one place of 8 × 16 points. A line of script was running in the shell, and a small sign faded in and out to say so. It now stands still.

**Bars that slid.** Some time later: 153 pictures in 12 seconds, with 505 ms of the processor's time, 4.2 % of one. 350 ms of that were layout. The page that lists the running programs asks for new values every 2 seconds. Its bars had this rule:

```css
.parts > div i { transition: width 0.4s; }
```

Every new value moved the bars softly to their new width for 0.4 seconds. At 60 pictures a second that is 24 pictures. Six looks in 12 seconds make 6 × 24 = 144 of the 153.

The changed area was tiny, and the kernel copied next to nothing. The expense lies before that. A change of width makes Blink calculate the layout again, paint, compare and hand over a list of changes. And whatever the amount of work, the processor, the memory and the display are woken for each frame and cannot stay in a deep state of rest.

The count also decided a question of design. The plan had been to give one tile of the desk a surface of its own, painted by its service, so that Blink could sleep. The count said what that would gain: with the rule removed, about one picture remains for each new value, one in two seconds. For that, the service would have to paint text without Blink. The tile stays a page, and one line was deleted instead, together with four of its kind in other pages. How many pictures remain on the laptop after the deletion has not been counted yet.

The rule for pages that follows: soft movement answers something that a person has just done. A measured value jumps.

## 11. Ways not taken

**The desk's program composites.** It has the layout already, and it could copy the windows into its canvas. Then every picture of a film would wake Blink's program, and each point would be copied twice, once into the canvas and once into the picture of the screen.

**A compositor as a process of its own.** That is the usual choice under Wayland, and it keeps mistakes in the compositor out of the kernel. Here it would add one exchange of messages for every frame, and that process would need the display engine's pictures and marks. The price of the chosen way is honest to state: a mistake in the cover is a mistake in the kernel, as section 7 shows.

**Chromium's own way.** Chromium shows a frame from another process with the class `RemoteFrame`. In version 122 its picture is a `cc::SurfaceLayer`, which names a surface of Chromium's display compositor, and its messages go to a host in Chromium's browser process. Glimmung's program has neither part. Both would have had to be written to get what a measured rectangle provides. This comes from reading the source and was not tried.

**A plane of the display engine for each window.** The engine can lay several pictures over each other while it sends them to the panel. It has five planes for each pipe, and each needs a share of the engine's buffer. The planes suit a few pictures that gain most from them, and cannot replace a list of any windows.

## 12. What holds elsewhere

- **For any system with windows:** the memory of a picture should belong to whoever shows it, not to whoever paints it. Then the end of a program is not an event for the screen.
- **For any interface that shows pictures at moments:** a picture was seen in the *first* frame that contained it. Wayland's protocol [presentation-time](https://wayland.app/protocols/presentation-time) reports the same fact with its event `presented`, and with `discarded` that a picture was never shown.
- **For the search for a late picture:** note when it was handed over, taken and seen. A difference of a whole frame is a mistake in counting until the opposite has been shown.
- **For a desk that should let a laptop rest:** count the pictures at rest before changing the design. The number of wake-ups matters, not the size of the area.
- **For this laptop only:** the times in section 9.

## 13. What is open

- The watts of section 9, and the desk's count at rest after the deleted line.
- A film in a page that scrolls, on the laptop.
- Pointer, keys and fingers in a window, used by a person. In the simulator the pointer and a tap arrived in the window's own points.
- Copying by the engines of the graphics instead of the processor. The cover stays, only the copy of the marked pieces changes.
- At most 16 layers fit on the screen, parts of surfaces included. What comes above that is not seen. No desk has reached the limit yet.

## 14. Where to look

In the repository, under `book/kern/devloop/`: `kernel/surface.c` (memory, moments, answers, parts), `kernel/cover.c` (one source for each point), `kernel/marks.c` (what each picture of the screen lacks), `kernel/console.c` (`exchange`), `js/www/window.js` and `js/services/desk/ui/programs.js` (the element and the list), `user/pattern/` (the first program with a window). The tests without a kernel are `host/covertest.c` and `host/surfacetest.c`, the latter with 31 checks. The design with its rules is in ticket F12-SURFACES. The records are `notes/hw-runs/2026-12-25-cycle49-gen24-windows.txt`, `…-gen28-tile.txt`, `…-gen30-no-late-pictures.txt`, `…-gen37-parts-of-a-surface.txt`, `…-desk-at-rest.txt` and `…-gen37-tasks-paints.txt`. In the book: section 17.3 and Exercise 17.8.

Outside:

- [Wayland, presentation-time](https://wayland.app/protocols/presentation-time).
- Chromium 122.0.6261.171, `third_party/blink/renderer/core/frame/remote_frame.h` and `child_frame_compositing_helper.cc`.

Related notes: [[PROJECT REPORT - F12-OS - When a display engine reads the picture]], [[PROJECT REPORT - F12-OS - A desktop drawn by a browser engine without a network]], [[PROJECT REPORT - F12-OS - What a 3D engine asks of a kernel without a graphics driver]], [[PROJECT REPORT - F12-OS - Who keeps the processor of an idle laptop awake]].
